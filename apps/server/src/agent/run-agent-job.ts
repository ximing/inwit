import type { AgentExecutionStep, AgentExecutionTurn, AgentTurnPhase, AgentType } from '@inwit/dto';
import type { JobRow } from '../db/schema.js';
import { AppError } from '../errors.js';
import { heartbeatJob, isJobRunning } from '../jobs/heartbeat.js';
import { LlmConfigUnavailableError, modelResponseError, resolveModelFor } from '../llm/models.js';
import { ModelTrace, runWithModelTrace } from '../llm/observability.js';
import {
  observationSessionForAgentJob,
  observationTraceMetadata,
  type ObservationSessionRequest,
} from './observation-session-logic.js';
import { logLlmUsage } from '../llm/usage.js';
import { logger } from '../utils/logger.js';
import { finishExecution, measureValue, saveExecutionSteps, saveExecutionTurns, startExecution, summarizeValue } from './executions.js';
import type { HostEvent } from './host-events.js';
import { auditMemoryToolPayload, auditMemoryToolValue, isMemoryAuditTool } from './memory-audit-logic.js';
import { extractAssistantText, isAssistantMessage } from './messages.js';
import { runWithAgentContext, type AgentRunContext } from './run-context.js';
import { committedPrelude, runHostTurn, withBusinessRun, type HostTurnResult } from './runtime-host.js';
import { AgentTerminalError } from './terminal-error.js';
import type { InwitTool } from './tool-adapter.js';
import { outputLimitSummary, summarizeAssistantTurn } from './turn-audit-logic.js';

export { AgentTerminalError } from './terminal-error.js';

const RUN_TIMEOUT_MS = 600_000;
const HEARTBEAT_MS = 15_000;
const CANCEL_PROBE_MS = 1_000;
const DEFAULT_MAX_TURNS = 24;
const CLOSING_TAIL_MAX = 300;

function closingTextTail(messages: readonly unknown[], max = CLOSING_TAIL_MAX): string | null {
  const text = extractAssistantText(messages).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const tail = text.length > max ? text.slice(-max) : text;
  return text.length > max ? `…${tail}` : tail;
}

export interface AgentJobRun {
  job: JobRow;
  agentType: AgentType;
  systemPrompt: string;
  userPrompt: string;
  tools: InwitTool[];
  maxTurns?: number;
  /** Wall clock for one prompt. A nudge gets the same budget again. */
  timeoutMs?: number;
  context?: Partial<Pick<AgentRunContext, 'documentId' | 'topicId'>> | undefined;
  /**
   * 业务入口给出的观测身份。conversation 优先按 conversationId 分组；
   * 未传时，非对话 Agent job 按 jobId 分组。
   */
  observationSession?: ObservationSessionRequest;
  beforeRun?: () => string | void | Promise<string | void>;
  verify?: (input: {
    messages: readonly unknown[];
    executionId: string;
    /** True when the loop was aborted and we are keeping output that already landed. */
    salvaging?: boolean;
  }) => Promise<string | null>;
  nudgePrompt?: string | ((err: unknown) => string);
  onEvent?: (event: HostEvent) => void;
  llmConfigId?: string;
}

function unresolved(result: HostTurnResult, executionId: string): AppError | AgentTerminalError | null {
  const status = result.outcome.status;
  if (status === 'waiting_resolution' || status === 'waiting_approval' || status === 'waiting_child') {
    const summary = `status=${status} executionId=${executionId} sessionId=${result.sessionId} turnId=${result.turnId}`;
    return new AgentTerminalError('工具效果可能已经落地，回合停在等待处理', summary);
  }
  if (status === 'completed' && result.outcome.stopReason === 'content_filter') {
    return AppError.of(502, 'LLM_UNAVAILABLE', 'content_filter');
  }
  if (status === 'failed' && !result.capped) {
    return modelResponseError('error', result.outcome.error?.message ?? result.outcome.stopReason ?? '');
  }
  return null;
}

export function runAgentJob(run: AgentJobRun): Promise<void> {
  return withBusinessRun(() => runAgentJobBody(run));
}

async function runAgentJobBody(run: AgentJobRun): Promise<void> {
  const { job } = run;
  const executionId = await startExecution({
    jobId: job.id,
    userId: job.userId,
    agentType: run.agentType,
  });
  const steps: AgentExecutionStep[] = [];
  const turns: AgentExecutionTurn[] = [];
  let phase: AgentTurnPhase = 'run';
  let closingTail: string | null = null;
  const pending: Promise<unknown>[] = [];

  try {
    await runWithAgentContext(
      {
        userId: job.userId,
        executionId,
        jobId: job.id,
        ...(run.context?.documentId ? { documentId: run.context.documentId } : {}),
        ...(run.context?.topicId ? { topicId: run.context.topicId } : {}),
      },
      async () => {
        const early = await run.beforeRun?.();
        if (typeof early === 'string') {
          await finishExecution({ executionId, status: 'done', resultSummary: early });
          return;
        }

        let resolved;
        try {
          resolved = await resolveModelFor(job.userId, run.llmConfigId);
        } catch (err) {
          if (err instanceof LlmConfigUnavailableError) throw new AgentTerminalError(err.message);
          if (err instanceof AppError && err.code === 'LLM_NOT_CONFIGURED') {
            throw new AgentTerminalError(err.message);
          }
          throw err;
        }
        const maxTokens = resolved.limits.maxOutputTokens;
        const toolStarted = new Map<string, { name: string; args: unknown; t: number }>();
        const maxTurns = run.maxTurns ?? DEFAULT_MAX_TURNS;
        const messages: unknown[] = [];
        let modelCalls = 0;
        let sessionId: string | undefined;
        let capped = false;
        let turnId = '';
        let cancelKind: 'timeout' | 'explicit' | null = null;
        let currentAbort: AbortController | undefined;

        const onEvent = (event: HostEvent) => {
          run.onEvent?.(event);
          if (event.type === 'tool_execution_start') {
            toolStarted.set(event.toolCallId, { name: event.toolName, args: event.args, t: Date.now() });
            return;
          }
          if (event.type === 'tool_execution_end') {
            const started = toolStarted.get(event.toolCallId);
            const project = (value: unknown, kind: 'args' | 'result') =>
              isMemoryAuditTool(event.toolName)
                ? auditMemoryToolPayload(event.toolName, value, kind, event.isError)
                : auditMemoryToolValue(event.toolName, value);
            const inputValue = project(started?.args, 'args');
            const outputValue = project(event.result, 'result');
            steps.push({
              tool: event.toolName,
              input_summary: summarizeValue(inputValue),
              output_summary: event.isError ? `error: ${summarizeValue(outputValue)}` : summarizeValue(outputValue),
              output_chars: measureValue(event.result),
              duration_ms: started ? Math.max(0, Date.now() - started.t) : 0,
            });
            pending.push(
              (async () => {
                await saveExecutionSteps(executionId, steps);
                await heartbeatJob(job.id);
              })(),
            );
            return;
          }
          if (event.type === 'message_end' && isAssistantMessage(event.message)) {
            const usage = event.message.usage;
            const turn = summarizeAssistantTurn({
              phase,
              index: turns.length,
              maxTokens,
              message: {
                provider: resolved.provider,
                model: resolved.modelId,
                stopReason: event.message.stopReason,
                usage: {
                  input: usage.input ?? 0,
                  output: usage.output ?? 0,
                  cacheRead: usage.cacheRead ?? 0,
                  cacheWrite: usage.cacheWrite ?? 0,
                  totalTokens: usage.totalTokens ?? 0,
                },
                content: event.message.content,
              },
            });
            turns.push(turn);
            logger.info('agent.turn', { jobId: job.id, executionId, agentType: run.agentType, turn });
            pending.push(
              (async () => {
                await saveExecutionTurns(executionId, turns);
                await logLlmUsage({
                  userId: job.userId,
                  executionId,
                  provider: resolved.provider,
                  model: resolved.modelId,
                  capability: 'chat',
                  promptTokens: usage.input,
                  completionTokens: usage.output,
                  totalTokens: usage.totalTokens,
                  costEstimate: usage.cost.total,
                  usageStatus: event.message.usageStatus,
                });
                await heartbeatJob(job.id);
              })(),
            );
          }
        };

        const trace = new ModelTrace(run.agentType, job.userId, [resolved.apiKey], true);
        const observation = observationSessionForAgentJob({
          agentType: run.agentType,
          jobId: job.id,
          payload: job.payload,
          requested: run.observationSession,
        });
        trace.annotate({
          hostRunId: executionId,
          ...(observation
            ? { sessionNamespace: observation.sessionNamespace, sessionId: observation.sessionId }
            : {}),
          metadata: {
            jobId: job.id,
            executionId,
            provider: resolved.provider,
            model: resolved.modelId,
            ...observationTraceMetadata(observation, job.payload),
          },
        });

        let sinceHeartbeat = HEARTBEAT_MS;
        const heartbeat = setInterval(() => {
          sinceHeartbeat += CANCEL_PROBE_MS;
          if (sinceHeartbeat >= HEARTBEAT_MS) {
            sinceHeartbeat = 0;
            void heartbeatJob(job.id);
          }
          void isJobRunning(job.id).then((running) => {
            if (!running && cancelKind === null) {
              cancelKind = 'explicit';
              logger.info('agent.run_cancelled', { jobId: job.id, agentType: run.agentType });
              currentAbort?.abort();
            }
          });
        }, CANCEL_PROBE_MS);
        heartbeat.unref();

        const runPrompt = async (prompt: string, resumePrelude?: readonly unknown[]) => {
          const controller = new AbortController();
          currentAbort = controller;
          if (cancelKind === 'explicit') controller.abort();
          const timer = setTimeout(() => {
            if (cancelKind === null) cancelKind = 'timeout';
            controller.abort();
          }, run.timeoutMs ?? RUN_TIMEOUT_MS);
          try {
            const result = await runHostTurn({
              model: resolved.bound,
              provider: resolved.provider,
              modelId: resolved.modelId,
              pricing: resolved.pricing,
              instructions: run.systemPrompt,
              prompt,
              tools: run.tools,
              maxIterations: Math.max(1, maxTurns - modelCalls),
              signal: controller.signal,
              onEvent,
              trace,
              pending,
              ...(resumePrelude
                ? { resumePrelude: resumePrelude as never }
                : sessionId
                  ? { sessionId }
                  : {}),
            });
            messages.push(...result.messages);
            modelCalls += result.modelCalls;
            sessionId = result.sessionId;
            capped = result.capped;
            turnId = result.turnId;
            return result;
          } finally {
            clearTimeout(timer);
          }
        };

        const settleCancelled = async (result: HostTurnResult): Promise<boolean> => {
          if (result.outcome.status !== 'cancelled') return false;
          if (cancelKind !== 'explicit' && run.verify) {
            try {
              const salvaged = await run.verify({ messages, executionId, salvaging: true });
              await finishExecution({
                executionId,
                status: 'done',
                resultSummary: salvaged !== null ? `${salvaged} salvaged=1` : 'salvaged=1',
              });
              logger.info('agent.run_salvaged', { jobId: job.id, agentType: run.agentType });
              return true;
            } catch {
              /* The output did not verify. The timeout stays retryable. */
            }
          }
          throw AppError.of(504, 'LLM_TIMEOUT');
        };

        try {
          await runWithModelTrace(trace, async () => {
            try {
            const first = await runPrompt(run.userPrompt);
            if (await settleCancelled(first)) {
              trace.finish('completed', { stopReason: 'cancelled' });
              return;
            }
            const blocked = unresolved(first, executionId);
            if (blocked) throw blocked;

            const verifyOnce = async () => (await run.verify?.({ messages, executionId })) ?? null;
            let resultSummary: string | null;
            try {
              try {
                resultSummary = await verifyOnce();
              } catch (firstErr) {
                if (cancelKind === 'explicit') throw firstErr;
                const nudge =
                  run.nudgePrompt === undefined
                    ? null
                    : typeof run.nudgePrompt === 'function'
                      ? run.nudgePrompt(firstErr)
                      : run.nudgePrompt;
                if (!nudge) throw firstErr;
                logger.info('agent.verify_nudge', {
                  jobId: job.id,
                  agentType: run.agentType,
                  error: firstErr instanceof Error ? firstErr.message : String(firstErr),
                });
                phase = 'nudge';
                const prelude = capped ? await committedPrelude(turnId) : undefined;
                const nudged = await runPrompt(nudge, prelude);
                if (await settleCancelled(nudged)) {
                  trace.finish('completed', { stopReason: 'cancelled' });
                  return;
                }
                const nudgedBlock = unresolved(nudged, executionId);
                if (nudgedBlock) throw nudgedBlock;
                resultSummary = await verifyOnce();
              }
            } catch (err) {
              closingTail = closingTextTail(messages);
              throw err;
            }
            await finishExecution({ executionId, status: 'done', resultSummary });
            trace.finish('completed', { output: resultSummary });
            } catch (err) {
              trace.finish('failed', { error: err });
              throw err;
            }
          });
        } finally {
          clearInterval(heartbeat);
          if (pending.length > 0) await Promise.all(pending.splice(0));
        }
      },
    );
  } catch (err) {
    if (pending.length > 0) await Promise.allSettled(pending.splice(0));
    const message = err instanceof Error ? err.message : String(err);
    const audit: string[] = [];
    if (err instanceof AgentTerminalError && err.resultSummary !== null) audit.push(err.resultSummary);
    else if (steps.length > 0) audit.push(`steps=${String(steps.length)}`);
    const limit = outputLimitSummary(turns);
    if (limit) audit.push(limit);
    if (closingTail) audit.push(`tail=${closingTail}`);
    await finishExecution({
      executionId,
      status: 'failed',
      error: message.slice(0, 2000),
      resultSummary: audit.length > 0 ? audit.join(' ') : null,
    });
    throw err;
  }
}

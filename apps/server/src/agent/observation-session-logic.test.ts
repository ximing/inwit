import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONVERSATION_SESSION_NAMESPACE,
  JOB_SESSION_NAMESPACE,
  observationSessionForAgentJob,
  observationTraceMetadata,
} from './observation-session-logic.js';

const CONV_A = '11111111-1111-4111-8111-111111111111';
const CONV_B = '22222222-2222-4222-8222-222222222222';
const MSG_A = '33333333-3333-4333-8333-333333333333';
const MSG_B = '44444444-4444-4444-8444-444444444444';
const JOB_A = '55555555-5555-4555-8555-555555555555';
const JOB_B = '66666666-6666-4666-8666-666666666666';

function conversationPayload(conversationId: string, assistantMessageId: string) {
  return { conversationId, assistantMessageId, dirtyDocumentIds: [] };
}

describe('observationSessionForAgentJob', () => {
  it('groups sidebar turns and message retries by conversationId', () => {
    const first = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: JOB_A,
      payload: conversationPayload(CONV_A, MSG_A),
      requested: { sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId: CONV_A },
    });
    const followUp = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: JOB_B,
      payload: conversationPayload(CONV_A, MSG_B),
      requested: { sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId: CONV_A },
    });
    const retry = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: '77777777-7777-4777-8777-777777777777',
      payload: conversationPayload(CONV_A, MSG_A),
    });
    expect(first).toEqual({ sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId: CONV_A });
    expect(followUp).toEqual(first);
    expect(retry).toEqual(first);
    expect(first?.sessionId).not.toBe(JOB_A);
  });

  it('does not mix different conversations', () => {
    const left = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: JOB_A,
      payload: conversationPayload(CONV_A, MSG_A),
    });
    const right = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: JOB_A,
      payload: conversationPayload(CONV_B, MSG_B),
    });
    expect(left?.sessionId).toBe(CONV_A);
    expect(right?.sessionId).toBe(CONV_B);
    expect(left).not.toEqual(right);
  });

  it('keeps conversation identity when a generic job session is also requested', () => {
    const session = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: JOB_A,
      payload: conversationPayload(CONV_A, MSG_A),
      requested: { sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_A },
    });
    expect(session).toEqual({ sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId: CONV_A });
    expect(observationTraceMetadata(session, conversationPayload(CONV_A, MSG_A))).toEqual({
      conversationId: CONV_A,
      assistantMessageId: MSG_A,
    });
  });

  it('does not invent a job session for a conversation that has no conversationId', () => {
    expect(
      observationSessionForAgentJob({
        agentType: 'conversation',
        jobId: JOB_A,
        payload: { assistantMessageId: MSG_A },
        requested: { sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_A },
      }),
    ).toBeNull();
    expect(observationTraceMetadata(null, conversationPayload(CONV_A, MSG_A))).toEqual({});
  });

  it('prefers the payload conversationId when the requested id points at another conversation', () => {
    const session = observationSessionForAgentJob({
      agentType: 'conversation',
      jobId: JOB_A,
      payload: conversationPayload(CONV_A, MSG_A),
      requested: { sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId: CONV_B },
    });
    expect(session?.sessionId).toBe(CONV_A);
  });

  it('groups retries of one job, and keeps different jobs apart', () => {
    const firstAttempt = observationSessionForAgentJob({
      agentType: 'concept_extract',
      jobId: JOB_A,
      payload: { batchId: 'batch-1' },
      requested: { sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_A },
    });
    const retry = observationSessionForAgentJob({
      agentType: 'concept_extract',
      jobId: JOB_A,
      payload: { batchId: 'batch-1', progress: { accepted: [] } },
    });
    const other = observationSessionForAgentJob({
      agentType: 'digest',
      jobId: JOB_B,
      payload: { documentId: CONV_A },
    });
    const chat = observationSessionForAgentJob({
      agentType: 'chat',
      jobId: JOB_A,
      payload: { documentId: CONV_B },
    });
    expect(firstAttempt).toEqual({ sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_A });
    expect(retry).toEqual(firstAttempt);
    expect(other).toEqual({ sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_B });
    expect(chat?.sessionId).toBe(JOB_A);
    expect(chat).not.toEqual(other);
    expect(observationTraceMetadata(firstAttempt, { batchId: 'batch-1' })).toEqual({});
  });

  it('ignores a conversation request on a non-conversation job and a job request aimed at another job', () => {
    expect(
      observationSessionForAgentJob({
        agentType: 'concept_extract',
        jobId: JOB_A,
        payload: conversationPayload(CONV_A, MSG_A),
        requested: { sessionNamespace: CONVERSATION_SESSION_NAMESPACE, sessionId: CONV_A },
      }),
    ).toEqual({ sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_A });
    expect(
      observationSessionForAgentJob({
        agentType: 'digest',
        jobId: JOB_A,
        payload: {},
        requested: { sessionNamespace: JOB_SESSION_NAMESPACE, sessionId: JOB_B },
      })?.sessionId,
    ).toBe(JOB_A);
  });

  it('does not invent a session when the job id is blank', () => {
    expect(
      observationSessionForAgentJob({
        agentType: 'digest',
        jobId: '   ',
        payload: {},
      }),
    ).toBeNull();
  });

  it('wires the stable id at the business entry and leaves translation on its own trace', () => {
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
    const run = read('./run-agent-job.ts');
    expect(run).toContain('observationSessionForAgentJob');
    expect(run.match(/new ModelTrace\(/g)).toHaveLength(1);
    const conversation = read('./conversation.ts');
    expect(conversation).toContain('CONVERSATION_SESSION_NAMESPACE');
    expect(conversation).toContain('sessionId: conversationId');
    const extract = read('./concept-extract.ts');
    expect(extract).toContain('JOB_SESSION_NAMESPACE');
    expect(extract).toContain('sessionId: job.id');
    const translation = read('../llm/translation-call.ts');
    expect(translation).not.toContain('sessionNamespace');
    expect(translation).not.toContain('observationSession');
    const directModel = read('../llm/models.ts');
    expect(directModel).not.toContain('sessionNamespace');
    expect(directModel).not.toContain('inwit.job');
  });
});

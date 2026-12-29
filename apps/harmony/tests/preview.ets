import { Reply, installTransport, setSession } from './Client'
import { User, DocumentDetail, UpdateDocumentInput } from '../generated/models'

const screen: string = 'PREVIEW_SCREEN'
const mockUser: User = {
  id: 'demo', email: 'user@example.org', displayName: '林舟', avatarUrl: null, createdAt: '', updatedAt: ''
}
let scratch = ''
let graded = false
const now = new Date().toISOString()

function sampleDay(delta: number): string {
  const date = new Date(now)
  date.setDate(date.getDate() + delta)
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') +
    '-' + String(date.getDate()).padStart(2, '0')
}

async function fixture(path: string, method: string, body: string | undefined, token: string, cookie: string): Promise<Reply> {
  let value = '[]'
  const endpoint = path.split('?')[0]
  if (endpoint === '/api/auth/me') value = JSON.stringify(mockUser)
  if (endpoint === '/api/llm-configs') value = '[{"id":"lm","provider":"deepseek","model":"deepseek-chat","isDefault":true,"baseUrl":null,"apiKeyPreview":"••••••","updatedAt":"NOW"}]'
  if (endpoint === '/api/ocr-config') value = 'null'
  if (endpoint === '/api/me/access-tokens') value = '[{"id":"access-1","name":"桌面脚本","preview":"••••••","createdAt":"NOW"}]'
  if (endpoint === '/api/memory/collections') value = '{"collections":[{"id":"group","title":"学习偏好","description":"记忆与复习的习惯","status":"active","entryCount":1,"updatedAt":"NOW"}],"entries":[{"id":"e","collectionId":"group","body":"遇到新概念时，先举一个例子。","status":"active","updatedAt":"NOW"}]}'
  if (endpoint === '/api/documents/archived') value = '{"items":[{"id":"old","title":"初次阅读的提纲","cardCount":2,"deletedAt":"NOW"}],"total":1}'
  if (endpoint === '/api/review/settings') value = '{"dailyReviewLimit":20,"dailyNewLimit":5,"startingEase":2.5,"fuzzyScale":1.2,"learningSteps":[1,3,6]}'
  if (endpoint === '/api/reports/latest') value = '{"report":null}'
  if (endpoint === '/api/annotation-resurface') value = '{"resurface":null}'
  if (endpoint === '/api/jobs/doc-1') value = '{"id":"doc-1","summary":"街角与街区的尺度","status":"running","type":"extract","createdAt":"NOW","updatedAt":"NOW","description":"正在提取 PDF 正文","payload":{"documentId":"doc-1"},"attempts":1}'
  if (endpoint === '/api/sync') value = '{"cursor":"1","changes":[],"reset":false,"more":false}'
  if (endpoint === '/api/auth/oidc/status') value = '{"enabled":true}'
  if (endpoint === '/api/topics') value = '[{"id":"t","title":"认知科学","goal":"学习如何学习","status":"active"},{"id":"s","title":"城市观察","goal":"街道和公共空间","status":"active"}]'
  if (endpoint === '/api/topics/doc-1') value = '{"id":"doc-1","title":"认知科学","goal":"学习如何学习","status":"active"}'
  if (endpoint.endsWith('/map/summary')) value = '{"totalNodes":12,"uncoveredNodes":3,"cardCount":43,"masteryPct":62}'
  if (endpoint.endsWith('/map')) value = '{"nodes":[{"id":"m1","title":"基础概念","cardCount":5,"docCount":2,"mastery":0.6,"status":"learning","children":[{"id":"m2","title":"记忆与遗忘","cardCount":2,"docCount":1,"mastery":0.5,"status":"learning","children":[]}]}]}'
  if (endpoint.endsWith('/map/job')) value = '{"job":null}'
  if (endpoint === '/api/cards/doc-1') value = '{"id":"doc-1","documentId":"doc-1","documentTitle":"间隔效应与长期记忆","concept":"间隔效应","tags":["认知科学","学习"],"acceptance":"accepted","example":"第二天、第四天和第七天回顾。","questions":[{"type":"cloze","question":"为什么间隔练习有利于长期记忆？","answer":"有助于反复提取。"}]}'
  if (endpoint.endsWith('/links')) value = '{"incoming":[],"outgoing":[]}'
  if (endpoint === '/api/documents') value = '{"items":[{"id":"doc-1","title":"间隔效应与长期记忆","topicTitle":"认知科学","source":"paste","preview":"与其在一天内重复阅读，不如把复习分散在几天里。","status":"digested","cardCount":4,"proposedCount":2,"updatedAt":"NOW"},{"id":"d2","title":"为什么我们总会低估完成任务的时间？","source":"chat","answer":"心理学家把这种倾向称为计划谬误。","status":"digested","cardCount":1,"proposedCount":0,"updatedAt":"NOW"},{"id":"d3","title":"街角与街区的尺度","source":"import","fileMime":"application/pdf","topicTitle":"城市观察","status":"pending","updatedAt":"NOW"}],"total":3}'
  if (endpoint === '/api/documents/pdf-sample') value = '{"id":"pdf-sample","title":"PDF 示例","status":"digested","fileMime":"application/pdf","cards":[]}'
  if (endpoint === '/api/documents/pdf-sample/file') value = '{"url":"https://fixture.invalid/sample.pdf","mime":"application/pdf"}'
  if (endpoint === '/api/documents/doc-1') value = '{"id":"doc-1","title":"间隔效应与长期记忆","topicId":"t","topicTitle":"认知科学","status":"digested","contentJson":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"把复习分散到几天里，比在同一天集中复习更有利于长期记忆。"}]}]},"cards":[{"id":"c1","concept":"间隔效应","example":"学习后第二天、第四天和第七天再回顾。","questions":[],"acceptance":"accepted"}]}'
  if (endpoint === '/api/documents/doc-1') {
    if (scratch) value = scratch
    if (method === 'PUT' && body) {
      const patch = JSON.parse(body) as UpdateDocumentInput
      const doc = JSON.parse(value) as DocumentDetail
      if (patch.contentJson) doc.contentJson = patch.contentJson
      if (patch.title !== undefined) doc.title = patch.title
      scratch = JSON.stringify(doc)
      value = scratch
    }
  }
  if (endpoint === '/api/documents/doc-1/annotations') value = '[{"id":"n1","quote":"把复习分散到几天里","note":"试着制定一次自己的复习计划。","createdAt":"NOW"}]'
  if (endpoint === '/api/documents/doc-1/canvas') value = '{"nodes":[]}'
  if (endpoint === '/api/conversations') value = '{"items":[{"id":"chat-1","title":"学习计划","updatedAt":"NOW"}]}'
  if (endpoint === '/api/conversations/chat-1') value = '{"id":"chat-1","title":"复习安排","messages":[{"id":"a","role":"user","content":"能帮我安排一周的复习吗？","documents":[{"id":"doc-1","title":"间隔效应与长期记忆"}],"actions":[],"status":"done"},{"id":"b","role":"assistant","content":"## 第一周的练习\\n\\n建议分成三次，每次都先尝试**主动回忆**。\\n\\n- 第 1 天，写下要点。\\n- 第 3 天，尝试默写。\\n- 第 7 天，复盘并调整。","documents":[],"actions":[],"status":"done"}]}'
  if (endpoint === '/api/review/today') value = '{"items":[{"card":{"id":"c1","concept":"间隔效应","documentId":"doc-1","questions":[{"question":"为什么间隔练习比集中练习更有利于长期记忆？","answer":"每次间隔之后都需要重新提取记忆，反复提取能加深记忆痕迹。"}]},"mapPlacement":{"topicTitle":"认知科学","nodePath":"学习与记忆"}}],"total":12,"reviewedToday":5,"truncated":0}'
  if (screen === 'reader' && endpoint === '/api/review/today') {
    value = graded ? '{"items":[],"total":6,"reviewedToday":6,"truncated":0}' :
      value.replace('"total":12', '"total":6').replace('"card":', '"reviewToken":"synthetic-grading","card":')
  }
  if (endpoint === '/api/review/c1/feedback' && method === 'POST') {
    if (!body || !body.includes('"reviewToken":"synthetic-grading"') ||
      !body.includes('"feedback":"remembered"') || !body.includes('"requestId":')) {
      return { status: 400, body: '{"error":{"message":"复习凭据与反馈不匹配"}}' }
    }
    graded = true
    value = '{}'
  }
  if (endpoint === '/api/review/stats') value = '{"streak":{"current":8,"longest":21},"totalCards":126,"masteredCount":35,"retention7d":87,"reviews7d":62,"overdueCount":2,"last7Days":{"forgot":3,"fuzzy":5,"remembered":54,"total":62},"forecast":[{"date":"' + sampleDay(0) + '","count":7},{"date":"' + sampleDay(1) + '","count":9},{"date":"' + sampleDay(2) + '","count":13},{"date":"' + sampleDay(3) + '","count":8},{"date":"' + sampleDay(4) + '","count":5},{"date":"' + sampleDay(5) + '","count":11},{"date":"' + sampleDay(6) + '","count":7}],"daily":[{"date":"' + sampleDay(-6) + '","forgot":0,"fuzzy":1,"remembered":5},{"date":"' + sampleDay(-5) + '","forgot":1,"fuzzy":0,"remembered":9},{"date":"' + sampleDay(-4) + '","forgot":0,"fuzzy":1,"remembered":6},{"date":"' + sampleDay(-3) + '","forgot":0,"fuzzy":0,"remembered":8},{"date":"' + sampleDay(-2) + '","forgot":1,"fuzzy":1,"remembered":10},{"date":"' + sampleDay(-1) + '","forgot":1,"fuzzy":2,"remembered":11},{"date":"' + sampleDay(0) + '","forgot":0,"fuzzy":0,"remembered":5}]}'
  if (endpoint === '/api/jobs') value = '{"items":[{"id":"j","summary":"街角与街区的尺度","status":"running","type":"extract","updatedAt":"NOW"}],"total":1}'
  if (endpoint === '/api/jobs/queue') value = '{"running":[{"id":"j","type":"extract","summary":"街角与街区的尺度","status":"running","startedElapsedSec":12,"description":"正在提取 PDF 正文"}],"pending":[{"id":"k","type":"weekly_report","summary":"本周学习周报","status":"pending","description":"等待前面的任务完成"}],"counts":{"pending":1,"running":1,"failed":0,"doneToday":5}}'
  if (endpoint === '/api/review/checkins') {
    const days = [8, 6, 10, 7, 8, 12, 14, 5].map((count: number, i: number): string =>
      '{"date":"' + sampleDay(i - 7) + '","count":' + count + '}')
    value = '{"days":[' + days.join(',') + ']}'
  }
  if (endpoint === '/api/review/stats/topics') value = '[{"topicId":"t","title":"认知科学","reviews7d":39,"retention7d":87},{"topicId":"s","title":"城市观察","reviews7d":23,"retention7d":87}]'
  if (endpoint === '/api/review/struggling') value = '[{"id":"c1","concept":"计划谬误","struggleCount":3},{"id":"c2","concept":"提取练习","struggleCount":2}]'
  if (endpoint === '/api/jobs/usage') value = '{"total":2500,"daily":[],"byType":[]}'
  return { status: 200, body: value.replace(/NOW/g, now) }
}

export function connect(expired: () => void): void {
  installTransport(fixture, expired)
  setSession('preview')
}
export async function restoreAccount(): Promise<User | null> { return screen === 'login' ? null : mockUser }
export async function clearSession(): Promise<void> {}
export async function signIn(mode: string, username: string, secret: string): Promise<User> { return mockUser }

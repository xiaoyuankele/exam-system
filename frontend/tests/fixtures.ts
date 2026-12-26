import { expect, type Page, type Route } from '@playwright/test'
import type { Decision, QuestionResult } from '../src/api'

const imagePath = '/api/questions/q1/images/diagram'
const task = {
  id: 'practice',
  title: '行测专项练习',
  questions: [
    {
      id: 'q1',
      stem: '观察图中的符号，选择最合适的描述。',
      options: [{ id: 'square', text: '正方形' }, { id: 'circle', text: '圆形' }],
      images: [{ id: 'diagram', url: imagePath, alt: '图中是一个圆形' }],
    },
    {
      id: 'q2',
      stem: '下列哪个数是偶数？',
      options: [{ id: 'one', text: '一' }, { id: 'two', text: '二' }],
      images: [],
    },
  ],
}

type Answers = Record<string, string>

export async function mockApi(page: Page) {
  const state = {
    empty: false,
    brokenImage: false,
    detailFailures: 0,
    detailRequests: 0,
    todayRequests: 0,
    savedAnswers: null as Answers | null,
    decisions: new Map<string, Decision>(),
    results: undefined as QuestionResult[] | undefined,
    submissions: [] as { answers: Answers }[],
    onSubmit: undefined as ((route: Route, answers: Answers) => Promise<void>) | undefined,
    unexpected: [] as string[],
    pageErrors: [] as string[],
  }

  page.on('pageerror', error => state.pageErrors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const key = request.method() + ' ' + path
    const decisionPath = path.match(/^\/api\/tasks\/([^/]+)\/decisions(?:\/([^/]+))?$/)
    if (decisionPath) {
      const [, taskId, id] = decisionPath
      if (request.method() === 'GET' && !id) {
        const decisions = Array.from(state.decisions).filter(([key]) => key.startsWith(taskId + '/')).map(([, value]) => value)
        return route.fulfill({ json: { decisions } })
      }
      if (request.method() === 'PUT' && id) {
        const body = request.postDataJSON()
        const decision = { ...body, question_id: decodeURIComponent(id), version: body.version + 1 }
        state.decisions.set(taskId + '/' + id, decision)
        return route.fulfill({ json: decision })
      }
    }
    switch (key) {
      case 'GET /api/artworks':
        return route.fulfill({ json: { items: [] } })
      case 'GET /api/knowledge':
        return route.fulfill({ json: { today: '2026-12-16', topics: [] } })
      case 'GET /api/materials':
        return route.fulfill({ json: { materials: [] } })
      case 'GET /api/tasks/open':
        return route.fulfill({ json: { tasks: [] } })
      case 'GET /api/learning':
        return route.fulfill({ json: { today: '2026-12-16', concepts: [] } })
      case 'GET /api/plan':
        return route.fulfill({ json: { today: '2026-12-16', week_start: '2026-12-14', stages: [], focuses: [], items: [], carryover: [] } })
      case 'GET /api/study-time':
        return route.fulfill({ json: { today: '2026-12-16', week_start: '2026-12-14', planned_minutes: null,
          total_seconds: 0, entries: [], timer: null } })
      case 'GET /api/tasks/today':
        state.todayRequests++
        return route.fulfill({ json: {
          task: state.empty ? null : { ...task, attempt_id: state.savedAnswers ? 'result' : null },
        } })
      case 'GET /api/tasks/practice/annotations':
        if (state.savedAnswers) state.unexpected.push(key + ' after submission')
        return route.fulfill({ json: { annotations: [] } })
      case 'GET ' + imagePath:
        if (state.brokenImage) return route.fulfill({ status: 404 })
        return route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><circle cx="60" cy="30" r="24" fill="teal"/></svg>',
        })
      case 'PUT /api/tasks/practice/submission': {
        const payload = request.postDataJSON()
        const decision_versions = Object.fromEntries(Array.from(state.decisions)
          .filter(([key]) => key.startsWith('practice/')).map(([, row]) => [row.question_id, row.version]))
        expect(payload).toEqual({ answers: payload.answers, decision_versions })
        state.submissions.push({ answers: payload.answers })
        if (state.onSubmit) return state.onSubmit(route, payload.answers)
        state.savedAnswers = payload.answers
        return route.fulfill({ json: { attempt_id: 'result' } })
      }
      case 'GET /api/attempts/result':
        state.detailRequests++
        if (state.detailFailures > 0) {
          state.detailFailures--
          return route.fulfill({ status: 503, json: { code: 'offline', message: '成绩暂时无法读取' } })
        }
        return route.fulfill({ json: {
          id: 'result', task_id: task.id, answers: state.savedAnswers,
          decisions: Array.from(state.decisions.values()),
          score: 3, max_score: 7, annotations: [], results: state.results, review: null, review_status: 'not_started',
        } })
      default:
        state.unexpected.push(key)
        return route.abort()
    }
  })
  return state
}

export async function openTask(page: Page) {
  await page.goto('/')
  await page.getByRole('link', { name: '进入今日练习', exact: true }).click()
  await expect(page.getByRole('heading', { name: task.title })).toBeVisible()
}

export async function confirmSubmission(page: Page) {
  await page.getByRole('button', { name: '正式交卷' }).click()
  await page.getByRole('button', { name: '确认交卷' }).click()
}

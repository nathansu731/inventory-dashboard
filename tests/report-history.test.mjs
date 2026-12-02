import assert from "node:assert/strict"
import test from "node:test"
import { fetchReportHistory } from "../lib/forecast-runs.ts"

const run = (i) => ({ runId: "RUN-" + i, status: i % 2 ? "DONE" : "FAILED" })

function serve(t, pages) {
  const cursors = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    options.signal.throwIfAborted()
    const params = new URL(url, "https://fixture.test").searchParams
    assert.equal(params.get("limit"), "100")
    const cursor = params.get("nextToken")
    cursors.push(cursor)
    const page = pages.get(cursor)
    assert.ok(page, "unexpected cursor")
    return page instanceof Response ? page : Response.json(page)
  })
  return cursors
}

test("reports traverse opaque cursors and empty pages, retaining each eligible run once", async t => {
  const first = Array.from({length: 100}, (_, i) => run(i))
  const cursor = "+/older=="
  const cursors = serve(t, new Map([
    [null, { items: first, nextToken: cursor, historyDays: 730 }],
    [cursor, { items: [], nextToken: "last", historyDays: 730 }],
    ["last", { items: [run(99), run(100), run(101)], historyDays: 730 }],
  ]))
  const history = await fetchReportHistory(new AbortController().signal)
  assert.deepEqual(cursors, [null, cursor, "last"])
  assert.deepEqual(history.items, [...first, run(100), run(101)])
  assert.equal(history.historyDays, 730)
})

test("reports honor a latest-only response even when a cursor is present", async t => {
  const cursors = serve(t, new Map([[null, { items: [run(9)], nextToken: "ignored", historyDays: 0 }]]))
  assert.deepEqual(await fetchReportHistory(new AbortController().signal), { items: [run(9)], historyDays: 0 })
  assert.deepEqual(cursors, [null])
})

for (const [problem, page] of [
  ["failed page", new Response(null, {status: 503})],
  ["repeated cursor", {items: [], nextToken: "older"}],
  ["missing items", {}],
  ["missing run ID", {items: [{}]}],
  ["changed plan scope", {items: [], historyDays: 62}],
]) {
  test("reports reject incomplete history on " + problem, async t => {
    serve(t, new Map([[null, { items: [run(0)], nextToken: "older", historyDays: null }], ["older", page]]))
    await assert.rejects(fetchReportHistory(new AbortController().signal))
  })
}

test("a cancelled report request stops pagination", async t => {
  serve(t, new Map())
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetchReportHistory(controller.signal), { name: "AbortError" })
})

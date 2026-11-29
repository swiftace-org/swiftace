import { afterEach, describe, expect, it, vi } from "vite-plus/test"

import {
  getSubmissionNotebookUrl,
  gradeNotebook,
  notebookDownloadUrl,
} from "./ai-evaluation.server"

vi.mock("@/lib/config.server", () => ({
  DATABASE_URL: "postgres://localhost/unused",
  OPENAI_BASE_URL: "https://model.example/v1",
}))
const link =
  "https://colab.research.google.com/drive/shared-notebook?resourcekey=public#scrollTo=abc"
const section = {
  title: "Summarize sales",
  description: "Calculate total revenue.",
  resources: null,
  evaluationGuideInternal: "Handle missing values.",
}
const notebook = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [
    { cell_type: "markdown", source: ["## Revenue"] },
    {
      cell_type: "code",
      source: ["sales.fillna(0).sum()"],
      outputs: [{ output_type: "stream", text: ["42"] }],
    },
  ],
}
afterEach(() => vi.unstubAllGlobals())

describe("AI assignment evaluation", () => {
  it("resolves supported Colab links without forwarding arbitrary origins or share parameters", () => {
    expect(notebookDownloadUrl(link)).toBe(
      "https://drive.usercontent.google.com/download?id=shared-notebook&export=download&confirm=t&resourcekey=public",
    )
    expect(
      notebookDownloadUrl(
        "https://colab.research.google.com/github/org/notebooks/blob/main/work.ipynb",
      ),
    ).toBe("https://raw.githubusercontent.com/org/notebooks/main/work.ipynb")
    expect(notebookDownloadUrl("https://colab.research.google.com.example/drive/work")).toBeNull()
  })
  it.each(["PASS", "FAIL"])("handles a %s verdict", async (status) => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(notebook))
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({ status, comments: "Check the revenue calculation." }),
                },
              ],
            },
          ],
        }),
      )
    vi.stubGlobal("fetch", fetcher)
    const verdict = await gradeNotebook(section, { notebook: link }, "test-key", "selected-model")
    const body = JSON.parse(fetcher.mock.calls[1][1].body)
    expect(body.model).toBe("selected-model")
    expect(body.reasoning).toEqual({ effort: "high" })
    expect(body.text.format.schema.properties.status.enum).toEqual(["PASS", "FAIL"])
    expect(body.input).toContain("Handle missing values.")
    expect(body.input).toContain("sales.fillna(0).sum()")
    expect(body.input).toContain("42")
    expect(verdict).toEqual({ status, comments: "Check the revenue calculation." })
  })
  it("keeps oversized notebooks pending instead of grading a partial submission", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ ...notebook, cells: [{ cell_type: "code", source: "x".repeat(160_001) }] }),
      )
    vi.stubGlobal("fetch", fetcher)
    await expect(gradeNotebook(section, { link }, "key", "model")).rejects.toThrow(
      "exceed the evaluation size limit",
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it("keeps private notebooks out of the model request", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 403 }))
    vi.stubGlobal("fetch", fetcher)
    await expect(gradeNotebook(section, { notebook: link }, "key", "model")).rejects.toThrow(
      "The notebook could not be read",
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it("requires one unambiguous link", () => {
    expect(getSubmissionNotebookUrl({ link: "https://example.com" })).toBeNull()
    expect(
      getSubmissionNotebookUrl({
        link,
        another: "https://colab.research.google.com/drive/different",
      }),
    ).toBeNull()
  })

  it("caps saved text per cell and removes model-generated links", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...notebook,
          cells: [
            {
              cell_type: "code",
              source: "print(data)",
              outputs: [{ text: "a".repeat(160_001) }, { text: "omitted second output" }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    status: "PASS",
                    comments: "[Click](https://example.com/a) or try example.org.",
                  }),
                },
              ],
            },
          ],
        }),
      )
    vi.stubGlobal("fetch", fetcher)
    const verdict = await gradeNotebook(section, { link }, "key", "model")
    const input = JSON.parse(JSON.parse(fetcher.mock.calls[1][1].body).input)
    expect(input.submission.cells[0].outputs).toMatchObject([
      { text: "a".repeat(1500), truncated: true },
      { text: "", truncated: true },
    ])
    expect(verdict.comments).toBe("[Click]([link removed]) or try example[.]org.")
  })

  it.each(["REVIEW", "unsupported", "incomplete"])("reports a %s response", async (status) => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(notebook))
      .mockResolvedValueOnce(
        Response.json({
          status: status === "incomplete" ? "incomplete" : "completed",
          output: [
            {
              type: "message",
              content: [
                { type: "output_text", text: JSON.stringify({ status, comments: "Feedback" }) },
              ],
            },
          ],
        }),
      )
    vi.stubGlobal("fetch", fetcher)
    await expect(gradeNotebook(section, { link }, "key", "model")).rejects.toThrow(
      "did not return a complete, valid grade",
    )
  })
})

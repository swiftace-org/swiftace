import { afterEach, describe, expect, it, vi } from "vite-plus/test"

import { gradeNotebook, notebookDownloadUrl } from "./ai-evaluation.server"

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
  it.each(["PASS", "FAIL", "REVIEW", "unsupported"])("handles a %s verdict", async (status) => {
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
    expect(body.input).toContain("Handle missing values.")
    expect(body.input).toContain("sales.fillna(0).sum()")
    expect(body.input).toContain("42")
    if (status === "PASS" || status === "FAIL")
      expect(verdict).toEqual({
        status,
        comments: "**AI evaluation**\n\nCheck the revenue calculation.",
      })
    else expect(verdict).toBeNull()
  })
  it("keeps oversized notebooks pending instead of grading a partial submission", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ ...notebook, cells: [{ cell_type: "code", source: "x".repeat(160_001) }] }),
      )
    vi.stubGlobal("fetch", fetcher)
    expect(await gradeNotebook(section, { link }, "key", "model")).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it("keeps private notebooks out of the model request", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 403 }))
    vi.stubGlobal("fetch", fetcher)
    await expect(gradeNotebook(section, { notebook: link }, "key", "model")).rejects.toThrow(
      "Notebook unavailable",
    )
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it("requires one unambiguous notebook and grading criteria", async () => {
    const fetcher = vi.fn()
    vi.stubGlobal("fetch", fetcher)
    expect(await gradeNotebook(section, { link: "https://example.com" }, "key", "model")).toBeNull()
    expect(
      await gradeNotebook(
        { ...section, description: null, evaluationGuideInternal: null },
        { link },
        "key",
        "model",
      ),
    ).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})

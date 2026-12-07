import { describe, expect, test } from "bun:test"
import { type MdNode, splitChatText, transformChatTree } from "../src/lib/chat/remark-chat"

const ANN = "11111111-1111-4111-8111-111111111111"
const keys = new Set(["WEB-12"])

describe("splitChatText", () => {
  test("splits out mentions and known task keys", () => {
    expect(splitChatText(`ask <@${ANN}> about WEB-12.`, keys)).toEqual([
      { type: "text", value: "ask " },
      { type: "mention", userId: ANN },
      { type: "text", value: " about " },
      { type: "task", key: "WEB-12" },
      { type: "text", value: "." },
    ])
  })

  test("leaves unknown keys, lower case and key-like fragments as text", () => {
    for (const text of ["WEB-13", "web-12", "XWEB-12", "WEB-12-b", "#WEB-12", "a/WEB-12"]) {
      expect(splitChatText(text, keys)).toEqual([{ type: "text", value: text }])
    }
  })

  test("plain text comes back whole", () => {
    expect(splitChatText("hello", keys)).toEqual([{ type: "text", value: "hello" }])
  })
})

describe("transformChatTree", () => {
  test("rewrites text into marked spans, but not inside code or links", () => {
    const tree: MdNode = {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: `hi <@${ANN}> WEB-12 ` },
            { type: "inlineCode", value: "WEB-12" },
            { type: "link", children: [{ type: "text", value: "WEB-12" }] },
            { type: "emphasis", children: [{ type: "text", value: "WEB-12" }] },
          ],
        },
        { type: "code", value: `<@${ANN}>` },
      ],
    }
    transformChatTree(tree, keys)
    const paragraph = tree.children?.[0]
    expect(paragraph?.children?.map((n) => [n.type, n.value, n.data?.hProperties])).toEqual([
      ["text", "hi ", undefined],
      ["text", ANN, { dataMention: ANN }],
      ["text", " ", undefined],
      ["text", "WEB-12", { dataTask: "WEB-12" }],
      ["text", " ", undefined],
      ["inlineCode", "WEB-12", undefined],
      ["link", undefined, undefined],
      ["emphasis", undefined, undefined],
    ])
    expect(paragraph?.children?.[6]?.children?.[0]?.data).toBeUndefined()
    expect(paragraph?.children?.[7]?.children?.[0]?.data?.hProperties).toEqual({
      dataTask: "WEB-12",
    })
    expect(tree.children?.[1]).toEqual({ type: "code", value: `<@${ANN}>` })
  })
})

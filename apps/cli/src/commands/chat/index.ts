import { defineGroup } from "../../registry/define"
import { detach, download } from "./files"
import { pin, pins, unpin } from "./pins"
import { list, markRead, search, view } from "./read"
import { watch } from "./watch"
import { edit, remove, send } from "./write"

export default defineGroup({
  name: "chat",
  summary: "Read, send, search and watch chat messages",
  description:
    "The workspace's chat: channels and direct conversations. CONVERSATION is a channel by\n" +
    "name (general, or '#general' quoted, since # starts a shell comment), its id or web link,\n" +
    "or a person as @me, @email or @Name for your direct conversation with them. MESSAGE is a\n" +
    "message id or its web link. In a message, mention people as <@me>, <@email> or <@Name>;\n" +
    "task keys like WEB-12 are linked. Messages may carry files (send --attach, download,\n" +
    "detach) and be pinned (pin, unpin, pins). Manage channels with `intesa channel`.",
  commands: [
    list,
    view,
    send,
    edit,
    remove,
    markRead,
    search,
    watch,
    pin,
    unpin,
    pins,
    download,
    detach,
  ],
  examples: [
    "intesa chat list --unread",
    "intesa chat view general",
    'intesa chat send general "WEB-12 is merged, <@mei@example.com>"',
    "intesa chat send general -A screenshot.png",
    "intesa chat watch",
  ],
})

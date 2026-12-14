import type { Generated } from "kysely"
import type { InterviewKind, PullRequestState, TokenKind, TokenScope } from "../schemas"

// Column names are camelCase here; CamelCasePlugin maps them to snake_case in SQL.
export type UserTable = {
  id: string
  name: string
  email: string
  // The picture shown for the user: their uploaded avatar while they have one (see
  // auth/avatars.ts), otherwise their Google picture.
  avatarUrl: string | null
  // The picture from their Google profile, which avatarUrl falls back to.
  googleAvatarUrl: string | null
  googleSub: string | null
  totpSecret: string | null
  totpEnabled: number
  createdAt: string
  updatedAt: string
}

export type SessionTable = {
  tokenHash: string
  userId: string
  pendingTwoFactor: number
  expiresAt: string
  createdAt: string
}

// Bearer tokens for the CLI and scripts. Like sessions, only the SHA-256 of the token is kept.
export type ApiTokenTable = {
  id: string
  userId: string
  name: string
  kind: TokenKind
  scope: TokenScope
  tokenHash: string
  // The token's last four characters, so people can tell their tokens apart.
  lastFour: string
  createdAt: string
  lastUsedAt: string | null
  // Null never expires.
  expiresAt: string | null
}

// A pending device sign-in. The device holds the device code (stored hashed); the person
// approving types the short user code. The token is minted when the device collects it.
export type DeviceAuthorizationTable = {
  deviceCodeHash: string
  userCode: string
  clientName: string
  status: "pending" | "approved" | "denied"
  // Who approved or denied it.
  userId: string | null
  createdAt: string
  expiresAt: string
  lastPolledAt: string | null
}

export type WorkspaceTable = {
  id: string
  name: string
  slug: string
  createdAt: string
  updatedAt: string
}

export type WorkspaceMemberTable = {
  id: string
  workspaceId: string
  userId: string
  role: "owner" | "member"
  createdAt: string
}

export type ProjectTable = {
  id: string
  workspaceId: string
  name: string
  key: string
  description: string | null
  taskCounter: number
  bugCounter: Generated<number>
  createdAt: string
  updatedAt: string
}

export type TaskTable = {
  id: string
  workspaceId: string
  projectId: string
  parentTaskId: string | null
  number: number
  title: string
  body: string | null
  status: string
  priority: string | null
  size: string | null
  dueAt: string | null
  // Fractional-index key ordering the task within its board column; see tasks/order.ts.
  position: string
  // Who reviewed the code / tested it. The `*Set` flag says the question was answered, so a
  // null user with the flag set means "nobody" and with it clear means "not answered yet".
  reviewedBy: string | null
  reviewedBySet: Generated<number>
  testedBy: string | null
  testedBySet: Generated<number>
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type TaskAssigneeTable = { taskId: string; userId: string }

// One row per stretch of time someone is assigned to a task. Open rows (unassignedAt null)
// mirror taskAssignees, which stays the source of current assignees; every write to it keeps
// these in step.
export type TaskAssignmentTable = {
  id: string
  taskId: string
  userId: string
  assignedAt: string
  unassignedAt: string | null
}

export type TagTable = {
  id: string
  workspaceId: string
  name: string
  color: string
  createdAt: string
}

export type TaskTagTable = { taskId: string; tagId: string }

export type TaskRelationshipTable = {
  id: string
  sourceTaskId: string
  targetTaskId: string
  type: "blocks" | "related"
  createdAt: string
}

export type TaskStatusHistoryTable = {
  id: string
  taskId: string
  fromStatus: string | null
  toStatus: string
  updatedAt: string
  updatedBy: string
}

export type CustomFieldDefinitionTable = {
  id: string
  projectId: string
  name: string
  type: string
  required: number
  options: string | null
  position: number
  createdAt: string
}

export type TaskCustomFieldValueTable = {
  taskId: string
  fieldId: string
  value: string
}

// A workspace's GitHub webhook. GitHub posts to /api/webhooks/github/<hookId>, signing each
// delivery with `secret`; `token` (optional) is for looking PRs up when they are linked by hand.
export type GithubWebhookTable = {
  workspaceId: string
  hookId: string
  secret: string
  // Merging a linked PR into this branch is what moves its task to review.
  mergeBranch: string
  // Where released code ends up (main); merges into it are when Intesa checks what reached it.
  productionBranch: Generated<string>
  token: string | null
  createdAt: string
  updatedAt: string
}

// A pull request linked to a task, by hand ("manual") or from a keyword in the PR ("auto").
// The details mirror GitHub and stay null until GitHub has been asked or has sent an event.
export type TaskPullRequestTable = {
  id: string
  taskId: string
  repo: string
  number: number
  url: string
  title: string | null
  author: string | null
  state: PullRequestState | null
  baseBranch: string | null
  // GitHub's updated_at for the details above, so an older event never overwrites a newer one.
  githubUpdatedAt: string | null
  // The commit the merge made on the base branch; null until merged (or not yet heard of).
  mergeCommitSha: Generated<string | null>
  // The production branch, once the PR's commits have been found in it (or it was marked so).
  releasedTo: Generated<string | null>
  // Who marked it as in the production branch by hand; null when the webhook found it there.
  releasedBy: Generated<string | null>
  source: "manual" | "auto"
  linkedBy: string | null
  createdAt: string
  updatedAt: string
}

// The newest pull_request event the workspace's webhook has applied for a PR.
export type GithubPullRequestTable = {
  workspaceId: string
  repo: string
  number: number
  githubUpdatedAt: string
}

// A merged PR's commits, by fingerprint (see github/fingerprint.ts), without merge commits. A
// squash merge also has the one commit it made in the base branch, marked `squash`.
export type PullRequestCommitTable = {
  workspaceId: string
  repo: string
  number: number
  fingerprint: string
  squash: Generated<number>
}

// A commit seen arriving in the production branch of one of the workspace's repositories.
export type ProductionCommitTable = {
  workspaceId: string
  repo: string
  fingerprint: string
  createdAt: string
}

// A PR someone unlinked from a task; keywords in it no longer link it there.
export type TaskPullRequestUnlinkTable = {
  taskId: string
  repo: string
  number: number
  createdAt: string
}

// A bug of a project, grouping the tasks that worked on it (bugTasks). Its title starts as its
// first task's; its description is its own.
export type BugTable = {
  id: string
  projectId: string
  number: number
  title: string
  body: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

// A task belongs to at most one bug; the bug is deleted with its last link.
export type BugTaskTable = { taskId: string; bugId: string; createdAt: string }

// A handle on a blob for an image a bug's description shows.
export type BugImageTable = {
  id: string
  bugId: string
  name: string
  mimeType: string
  size: number
  blobHash: string
  createdAt: string
}

// An avatar a user uploaded (PNG, JPEG, GIF or WebP), one per user.
export type UserAvatarTable = {
  userId: string
  mimeType: string
  size: number
  content: Uint8Array
  updatedAt: string
}

// A candidate's interview in a workspace. Scores are 1-4; experience ones are null when not
// judged.
export type InterviewTable = {
  id: string
  workspaceId: string
  kind: InterviewKind
  candidateName: string
  candidateEmail: string
  position: string
  jobDescriptionUrl: string | null
  interviewerId: string
  heldAt: string
  durationMinutes: number
  theoryScore: number
  practicalScore: number
  communicationScore: number
  experienceArchitecture: number | null
  experienceDepth: number | null
  experienceBreadth: number | null
  experienceCurrency: number | null
  experiencePassion: number | null
  experienceAi: number | null
  experienceIndustry: number | null
  body: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

// The candidate's resume for an interview, at most one.
export type InterviewResumeTable = {
  interviewId: string
  name: string
  mimeType: string
  size: number
  content: Uint8Array
  updatedAt: string
  // The token of the resume's shareable link (see interviews/service.ts).
  shareToken: string
}

// A chat conversation in a workspace: a named channel, or a direct conversation of two members
// (one member for notes to yourself). See chat/service.ts.
export type ChatChannelTable = {
  id: string
  workspaceId: string
  kind: "channel" | "direct"
  // Channels only: unique in the workspace, lower case.
  name: string | null
  description: string | null
  visibility: "public" | "private" | null
  directKey: string | null
  // The seq of the newest message; bumped in the transaction that writes it.
  messageCounter: Generated<number>
  lastMessageAt: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type ChatMemberTable = {
  channelId: string
  userId: string
  // Messages up to this seq have been read.
  lastReadSeq: Generated<number>
  joinedAt: string
}

export type ChatMessageTable = {
  id: string
  channelId: string
  seq: number
  authorId: string
  body: string
  clientId: string | null
  createdAt: string
  editedAt: string | null
  pinnedAt: string | null
  // Null once the person who pinned it is gone.
  pinnedBy: string | null
}

// A file on a chat message: a handle on a blob. messageId is null while the upload waits for
// its message to be sent; unsent ones are swept after a day.
export type ChatAttachmentTable = {
  id: string
  channelId: string
  messageId: string | null
  uploaderId: string
  name: string
  mimeType: string
  size: number
  blobHash: string
  createdAt: string
}

export type ChatLinkPreviewTable = {
  url: string
  status: "ok" | "failed"
  kind: "page" | "image" | null
  title: string | null
  description: string | null
  imageUrl: string | null
  siteName: string | null
  fetchedAt: string
}

export type Database = {
  // A task's handle on a blob.
  artifacts: {
    id: string
    taskId: string
    name: string
    mimeType: string
    size: number
    blobHash: string
    createdAt: string
    updatedAt: string
  }
  // File bytes, stored once per distinct content under their SHA-256 (hex), deleted with their
  // last artifact, bug image or chat attachment.
  blobs: {
    hash: string
    size: number
    content: Uint8Array
  }
  users: UserTable
  userAvatars: UserAvatarTable
  sessions: SessionTable
  apiTokens: ApiTokenTable
  deviceAuthorizations: DeviceAuthorizationTable
  workspaces: WorkspaceTable
  workspaceMembers: WorkspaceMemberTable
  projects: ProjectTable
  tasks: TaskTable
  taskAssignees: TaskAssigneeTable
  taskAssignments: TaskAssignmentTable
  tags: TagTable
  taskTags: TaskTagTable
  taskRelationships: TaskRelationshipTable
  taskStatusHistory: TaskStatusHistoryTable
  customFieldDefinitions: CustomFieldDefinitionTable
  taskCustomFieldValues: TaskCustomFieldValueTable
  githubWebhooks: GithubWebhookTable
  taskPullRequests: TaskPullRequestTable
  githubPullRequests: GithubPullRequestTable
  taskPullRequestUnlinks: TaskPullRequestUnlinkTable
  pullRequestCommits: PullRequestCommitTable
  productionCommits: ProductionCommitTable
  bugs: BugTable
  bugTasks: BugTaskTable
  bugImages: BugImageTable
  interviews: InterviewTable
  interviewResumes: InterviewResumeTable
  chatChannels: ChatChannelTable
  chatMembers: ChatMemberTable
  chatMessages: ChatMessageTable
  chatMentions: { messageId: string; userId: string }
  chatMessageTasks: { messageId: string; taskId: string }
  chatMessageLinks: { messageId: string; url: string; position: number }
  chatLinkPreviews: ChatLinkPreviewTable
  chatAttachments: ChatAttachmentTable
  // A browser's Web Push endpoint and the keys its payloads are encrypted with (ADR 0039).
  pushSubscriptions: {
    id: string
    userId: string
    // The browser session that saved it; it is deleted with that session.
    sessionTokenHash: string
    endpoint: string
    p256dh: string
    auth: string
    createdAt: string
    updatedAt: string
  }
  // The single VAPID key pair (id 1) that signs every push, base64url-encoded.
  vapidKeys: { id: number; publicKey: string; privateKey: string; createdAt: string }
}

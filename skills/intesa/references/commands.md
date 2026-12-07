# intesa command reference

`intesa <noun> <verb>`; `<arg>` is required and `[arg]` optional. Every command also takes the global flags: `-w`, `-p`, `--host`, `--json`, `--fields`, `-q`, `--yes`, `--dry-run`, `--no-color`, `--debug`. Run `intesa schema <command words>` for a command's flags and output fields.

## auth

- `intesa auth login`: Sign in to an Intesa server
- `intesa auth logout`: Sign out and revoke the stored token
- `intesa auth status`: Show who you are signed in as
- `intesa auth token`: Print the active token

```sh
intesa auth login --host https://pm.example.com
intesa auth login --with-token < token.txt
intesa auth login --dev --email me@example.com
intesa auth logout
intesa auth logout --host https://pm.example.com
intesa auth status
intesa auth status --json --fields user,scope
intesa auth token
curl -H "Authorization: Bearer $(intesa auth token)" …
```

## workspace (alias ws)

- `intesa workspace list` (alias ls): List your workspaces
- `intesa workspace view [slug]`: Show a workspace
- `intesa workspace create <name>`: Create a workspace
- `intesa workspace rename <new-name>`: Rename the current workspace
- `intesa workspace use <slug>`: Set the default workspace

```sh
intesa workspace list
intesa ws list --json --fields slug,role
intesa workspace view
intesa ws view acme --json
intesa workspace create "Acme Corp"
intesa ws create Acme --slug acme
intesa workspace rename "Acme Inc"
intesa ws rename "Acme Inc" -w acme
intesa workspace use acme
intesa ws use acme --local
```

## project (alias p)

- `intesa project list` (alias ls): List the workspace's projects
- `intesa project view [key]`: Show a project
- `intesa project create <name>`: Create a project
- `intesa project edit [key]`: Rename a project or change its description
- `intesa project delete <key>`: Delete a project and all of its tasks
- `intesa project use <key>`: Set the default project

```sh
intesa project list
intesa p list --json --fields key,name
intesa project view WEB
intesa p view --json --fields key,taskCounts
intesa project create "Website Redesign"
intesa p create Web --key WEB
intesa project edit WEB --name "Website"
intesa p edit WEB --no-description
intesa project delete WEB
intesa p delete WEB --yes
intesa project use WEB
intesa p use WEB --local
```

## task (alias t)

- `intesa task list` (alias ls): List and filter tasks
- `intesa task view <task>`: Show a task
- `intesa task create` (alias new): Create a task
- `intesa task edit <task>`: Change a task's title, description, priority, due date, people, tags or fields
- `intesa task move <task> <status>` (alias mv): Move a task to a status, optionally placing it in the column
- `intesa task start <task>`: Move a task to In progress
- `intesa task review <task>`: Move a task to Review
- `intesa task done <task>`: Move a task to Complete
- `intesa task assign <task> [people...]`: Assign people to a task
- `intesa task unassign <task> [people...]`: Remove people from a task
- `intesa task delete <task>` (alias rm): Delete a task and its subtasks
- `intesa task history <task>`: Show a task's status changes
- `intesa task link <task> <other>`: Link two tasks: one blocks the other, or they are related
- `intesa task unlink <task> <other>`: Remove a relationship between two tasks
- `intesa task search <query...>`: Find tasks in the workspace by title or key
- `intesa task open <task>`: Open a task in the browser
- `intesa task url <task>`: Print a task's web link

```sh
intesa task list -p WEB
intesa task list --mine --sort due
intesa task list -s todo,in_progress -a me
intesa task list -Q 'assignee:me -tag:bug has:due' --json --fields key,title,status
intesa task view WEB-12
intesa task view 12 -p WEB --history
intesa task view WEB-12 --json --fields key,status,subtasks
intesa task create -T "Fix login redirect" -a @me -t auth --priority high
intesa task create --parent WEB-12 -T "Write tests"
intesa task create -p WEB -T Notes -F notes.md --field Estimate=3
intesa task create -T "Hotfix" -s complete --reviewed-by @me --tested-by none
intesa task edit WEB-12 -T "Fix the login redirect" --priority urgent
intesa task edit WEB-12 --add-assignee @me --remove-tag blocked --no-due
intesa task edit WEB-12 --field Estimate=5 --clear-field Stage
intesa task edit WEB-12 --reviewed-by mei@example.com --tested-by none
intesa task edit WEB-12 --released
intesa task edit WEB-12 --pr acme/web#482 --remove-pr 480
intesa task edit WEB-12
intesa task move WEB-12 review
intesa task move WEB-12 todo --top
intesa task move WEB-12 in_progress --after WEB-9
intesa task move WEB-12 complete --subtasks match --json
intesa task move WEB-12 complete --reviewed-by mei@example.com --tested-by @me
intesa task move WEB-12 in_progress --pr acme/web#482
intesa task start WEB-12
intesa task start WEB-12 --pr https://github.com/acme/web/pull/482
intesa task review WEB-12
intesa task done WEB-12
intesa task done WEB-12 --reviewed-by mei@example.com --tested-by none
intesa task assign WEB-12
intesa task assign WEB-12 @me "Mei Chen"
intesa task unassign WEB-12
intesa task unassign WEB-12 mei@example.com
intesa task delete WEB-12
intesa task delete WEB-12 --yes
intesa task history WEB-12
intesa task history WEB-12 --json
intesa task link WEB-12 --blocks WEB-14
intesa task link WEB-12 --blocked-by API-3
intesa task link WEB-12 --related WEB-7
intesa task unlink WEB-12 WEB-14
intesa task unlink WEB-12 WEB-7 --type related
intesa task search login redirect
intesa task search WEB-1
intesa task search auth --json --fields key,title
intesa task open WEB-12
intesa task url WEB-12
intesa task url 12 -p WEB
```

## github

- `intesa github view`: Show the workspace's GitHub webhook
- `intesa github create`: Create the workspace's GitHub webhook, or give it a new secret (owners only)
- `intesa github edit`: Change the webhook's branches (owners only)
- `intesa github token`: Set the GitHub token from stdin (owners only)
- `intesa github delete`: Delete the workspace's GitHub webhook (owners only)

```sh
intesa github view
intesa github view --json --fields url
intesa github create
intesa github create --json --fields url,secret
intesa github create --yes
intesa github edit --merge-branch qa
intesa github edit --production-branch main
intesa github token < token.txt
intesa github token --clear
intesa github delete
intesa github delete --yes
```

## member

- `intesa member list` (alias ls): List the workspace's members
- `intesa member add <email>`: Add someone to the workspace
- `intesa member role <member> <role>`: Change a member's role
- `intesa member remove <member>`: Remove a member from the workspace
- `intesa member leave`: Leave the workspace

```sh
intesa member list
intesa member list --json --fields email,role
intesa member add ada@example.com
intesa member add ada@example.com --role owner
intesa member role ada@example.com owner
intesa member role @me member
intesa member remove ada@example.com
intesa member remove ada@example.com --yes
intesa member leave -w acme
intesa member leave -w acme --yes
```

## tag

- `intesa tag list` (alias ls): List the workspace's tags
- `intesa tag create <name>`: Create a tag
- `intesa tag edit <tag>`: Rename or recolour a tag
- `intesa tag delete <tag>`: Delete a tag

```sh
intesa tag list
intesa tag list --json --fields name,color
intesa tag create Urgent
intesa tag create Urgent --color magenta
intesa tag edit Urgent --name "Very urgent"
intesa tag edit Urgent --color gray
intesa tag delete Urgent
intesa tag delete Urgent --yes
```

## field

- `intesa field list` (alias ls): List a project's custom fields
- `intesa field create <name>`: Add a custom field to a project
- `intesa field edit <field>`: Rename a custom field or change its options
- `intesa field delete <field>`: Delete a custom field and its values

```sh
intesa field list -p WEB
intesa field list --json --fields name,type,options
intesa field create Estimate --type number -p WEB
intesa field create Stage --type select --option Alpha --option Beta --required
intesa field edit Stage --add-option "Release candidate"
intesa field edit Stage --remove-option Alpha
intesa field edit Estimate --required
intesa field delete Estimate -p WEB
intesa field delete Estimate --yes
```

## artifact (alias a)

- `intesa artifact list <task>` (alias ls): List a task's artifacts
- `intesa artifact upload <task> <file...>`: Upload files to a task
- `intesa artifact download <task> <artifact>`: Download an artifact
- `intesa artifact view <task> <artifact>`: Show a Markdown artifact or open any other in the browser
- `intesa artifact edit <task> <artifact>`: Edit a Markdown artifact in your editor
- `intesa artifact replace <task> <artifact> <file>`: Replace a Markdown artifact with a file
- `intesa artifact delete <task> <artifact>`: Delete an artifact

```sh
intesa artifact list WEB-12
intesa a list WEB-12 --json --fields id,name,size
intesa artifact upload WEB-12 spec.pdf notes.md
intesa artifact upload WEB-12 *.md --continue-on-error
intesa artifact download WEB-12 spec.pdf
intesa artifact download WEB-12 notes.md -o -
intesa artifact download WEB-12 spec.pdf -o ~/Downloads --force
intesa artifact view WEB-12 notes.md
intesa artifact view WEB-12 spec.pdf
intesa artifact view WEB-12 spec.pdf --no-browser
intesa artifact edit WEB-12 notes.md
EDITOR='code --wait' intesa a edit WEB-12 notes.md
intesa artifact replace WEB-12 notes.md ./drafts/notes.md
intesa artifact delete WEB-12 spec.pdf
intesa a delete WEB-12 spec.pdf --yes
```

## bug (alias b)

- `intesa bug list` (alias ls): List a project's bugs
- `intesa bug view <bug>`: Show a bug
- `intesa bug edit <bug>`: Change a bug's title or description
- `intesa bug reopen <bug>`: Open a regression task for a resolved bug

```sh
intesa bug list -p WEB
intesa b list --status pending --json --fields key,title
intesa bug view WEB-B3
intesa b view web-b3 --json --fields key,status,tasks
intesa bug edit WEB-B3 -T "Login fails with SSO"
intesa bug edit WEB-B3 -F steps.md
intesa bug reopen WEB-B3
intesa bug reopen WEB-B3 -T "Login fails again" -a @me --priority high
```

## interview (alias iv)

- `intesa interview list` (alias ls): List the workspace's interviews
- `intesa interview view <interview>`: Show an interview
- `intesa interview create` (alias new): Record a technical interview
- `intesa interview edit <interview>`: Change an interview
- `intesa interview download <interview>`: Download an interview's resume
- `intesa interview export`: Export interviews as a CSV spreadsheet for HR
- `intesa interview delete <interview>`: Delete an interview

```sh
intesa interview list
intesa interview list --position backend --json --fields candidateName,heldAt,average
intesa iv ls --interviewer @me --from 2026-11-01 --min-average 3
intesa interview view ada@example.com
intesa iv view 3aa90503-37f8-49de-a2c3-9b0a9e5294ac --json
intesa interview create -n "Ada Lovelace" -e ada@example.com --position "Backend Engineer" --at "2026-12-01 10:30" -d 60 --theory 4 --practical good --communication 3
intesa iv create -n "Grace Hopper" -e grace@example.com --position SRE --at now -d 45 --theory 3 --practical 3 --communication 4 --depth 4 --ai 3 -r cv.pdf -F notes.md
intesa interview edit ada@example.com --communication 4 --industry 3
intesa iv edit 3aa90503-37f8-49de-a2c3-9b0a9e5294ac --no-ai --resume cv-v2.pdf
intesa interview download ada@example.com
intesa iv download ada@example.com -o ~/Downloads --force
intesa interview export
intesa interview export --position backend --from 2026-11-01 -o ~/Downloads
intesa iv export --min-average 3 -o - > shortlist.csv
intesa interview delete ada@example.com
intesa iv delete <id> --yes
```

## chat

- `intesa chat list` (alias ls): List your conversations with what is unread
- `intesa chat view <conversation>`: Show a conversation's latest messages
- `intesa chat send <conversation> [text]`: Send a message
- `intesa chat edit <message> [text]`: Change one of your messages
- `intesa chat delete <message>`: Delete a message
- `intesa chat mark-read <conversation>`: Mark a conversation read
- `intesa chat search <query>`: Search messages
- `intesa chat watch [conversation]`: Print new messages as they arrive
- `intesa chat pin <message>`: Pin a message
- `intesa chat unpin <message>`: Unpin a message
- `intesa chat pins <conversation>`: List a conversation's pinned messages
- `intesa chat download <message>`: Download a message's files
- `intesa chat detach <message> <attachment>`: Remove a file from a message

```sh
intesa chat list
intesa chat list --unread --json --fields title,unread,mentions,url
intesa chat view general
intesa chat view @mei@example.com -n 50
intesa chat view general --before 120 --json --fields seq,author,body,createdAt
intesa chat send general "WEB-12 is ready for review, <@mei@example.com>"
intesa chat send @mei@example.com -b "Can you look at WEB-12?"
intesa chat send general "Crash on login" -A screenshot.png -A crash.log
intesa chat send release -F notes.md --json --fields id,url
intesa chat edit 6f1c2d3e-0000-4000-8000-000000000000 "Fixed in WEB-14 instead"
intesa chat edit https://pm.example.com/w/acme/chat/<id>?at=12 -F message.md
intesa chat edit 6f1c2d3e-0000-4000-8000-000000000000 -b ""
intesa chat delete 6f1c2d3e-0000-4000-8000-000000000000 --yes
intesa chat mark-read general
intesa chat mark-read @mei@example.com
intesa chat search "release notes"
intesa chat search deploy --in general --json --fields conversation,author,body,url
intesa chat watch
intesa chat watch general --edits
intesa chat watch @mei@example.com --no-mine -n 1 --json
intesa chat pin 6f1c2d3e-0000-4000-8000-000000000000
intesa chat pin https://pm.example.com/w/acme/chat/<id>?at=12
intesa chat unpin 6f1c2d3e-0000-4000-8000-000000000000
intesa chat pins general
intesa chat pins @mei@example.com --json --fields seq,author,body,pinned,url
intesa chat download https://pm.example.com/w/acme/chat/<id>?at=12
intesa chat download 6f1c2d3e-0000-4000-8000-000000000000 -o ~/Downloads --force
intesa chat download <message> --name report.pdf -o - > report.pdf
intesa chat detach https://pm.example.com/w/acme/chat/<id>?at=12 old-draft.pdf
intesa chat detach 6f1c2d3e-0000-4000-8000-000000000000 screenshot.png --yes
```

## channel

- `intesa channel list` (alias ls): List the channels you can see
- `intesa channel view <channel>`: Show a channel and its members
- `intesa channel create <name>` (alias new): Create a channel
- `intesa channel edit <channel>`: Rename a channel, or change its description or visibility
- `intesa channel delete <channel>`: Delete a channel
- `intesa channel join <channel>`: Join a public channel
- `intesa channel leave <channel>`: Leave a channel
- `intesa channel invite <channel> <person...>` (alias add): Add people to a channel
- `intesa channel remove <channel> <person>`: Remove someone from a channel

```sh
intesa channel list
intesa channel list --json --fields name,visibility,joined
intesa channel view general
intesa channel view general --json --fields members
intesa channel create release -D "Release coordination"
intesa channel create leads --private -m mei@example.com,@me --json --fields id,name,url
intesa channel edit release --name releases
intesa channel edit leads --public -D "Open to all"
intesa channel delete old-launch --yes
intesa channel join general
intesa channel leave random
intesa channel invite leads mei@example.com
intesa channel invite release "Una Ito" ben@example.com --json --fields name,members
intesa channel remove leads mei@example.com --yes
```

## config

- `intesa config get <key>`: Print the value of a configuration key
- `intesa config list` (alias ls): Print every configuration key and its value
- `intesa config set <key> <value>`: Set a configuration key

```sh
intesa config get editor
intesa config get host --json
intesa config list
intesa config list --json
intesa config set host https://pm.example.com
intesa config set editor 'code --wait'
intesa config set prompt disabled
```

## token

- `intesa token list` (alias ls): List your API tokens
- `intesa token create`: Create a personal access token
- `intesa token revoke <id>`: Revoke an API token

```sh
intesa token list
intesa token list --json --fields id,name,expiresAt
intesa token create --name ci --scope read
intesa token create --name laptop --expires 90d
INTESA_TOKEN=$(intesa token create --name agent) intesa api /me
intesa token revoke 3f2c0d1e-...
intesa token revoke 3f2c0d1e-... --yes
```

## me

- `intesa me view`: Show your account
- `intesa me edit`: Change your display name
- `intesa me 2fa <action>`: Enable or disable two-factor sign-in

```sh
intesa me
intesa me --json --fields email,totpEnabled
intesa me edit --name "Alan Turing"
intesa me 2fa enable
intesa me 2fa enable --json
intesa me 2fa disable --code 123456
```

## Other commands

- `intesa board [key]`: Open a project's board full screen
- `intesa status`: Show your recent projects, your tasks and what is due soon
- `intesa week [week]`: Show what each person worked on in a week
- `intesa api <path>`: Make an authenticated request to the Intesa API
- `intesa schema [command...]`: Describe commands, flags and exit codes as JSON
- `intesa completion <shell>`: Generate a shell completion script
- `intesa mcp`: Serve intesa's commands to AI agents as MCP tools

```sh
intesa board
intesa board WEB
intesa board WEB-12
intesa status
intesa status -w acme --json --fields assigned
intesa week
intesa week last
intesa week 2026-10-05 --raw | pbcopy
intesa week --format simple | pbcopy
intesa week --json
intesa api /me
intesa api /workspaces -f name=Acme -f slug=acme
intesa api -X PATCH /tasks/TASK_ID -F priority=null
intesa api -X GET /workspaces/WS_ID/tasks/search -f q=login
intesa api -X PUT /tasks/TASK_ID/artifacts/ID --input notes.md -H 'Content-Type: text/markdown'
intesa schema
intesa schema api
intesa schema config set
intesa completion bash
intesa completion powershell
claude mcp add intesa -- intesa mcp
claude mcp add intesa-web -- intesa mcp -w acme -p WEB
```

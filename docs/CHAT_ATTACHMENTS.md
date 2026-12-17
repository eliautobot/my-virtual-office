# Chat attachments in My Virtual Office

Use the **＋** button, drop files on the chat, paste files, or select **Attach** in your
Library. Up to ten files can go with one message. The Library accepts any format,
including ZIP, GLB, FBX, BLEND, unknown extensions, files without extensions and empty
files. MVO keeps original bytes, including image metadata. It does not execute or unpack
uploads. The provider and tools you choose may process copies.

**In MVO** means a file is in your account's Library. It has not been sent to the agent
yet. Press **Send** to share it. When a provider confirms a turn, the chat can show
**Provider accepted** with a count of native attachments and private file references.
This is not proof that the model opened, understood or processed the files. A queued
turn, uncertain response or provider without a receipt is not counted as confirmed.

## Size and retries

- There is no default per-file cap for the Library. An explicit positive
  `chat.attachmentMaxMb` still applies. Your available account storage
  (`chat.attachmentQuotaMb`, default 2 GiB total), available disk space, and
  any proxy or provider limits still matter. The server reserves disk headroom.
- Uploads over 4 MiB travel in 4 MiB chunks. MVO can retry a lost chunk response or
  final confirmation without duplicating the file. You can cancel or retry an upload.
  Retry from the beginning after an office restart or an hour without progress. An
  upload retry does not send a chat message.
- A failed upload blocks Send until you remove or retry it. If a provider refuses a file,
  the MVO copy stays in the Library. If delivery is uncertain, check the provider's
  conversation before trying again. Do not assume a rejected message means earlier
  file transfers were rolled back.

## What the provider receives

MVO first uses the provider's own file interface. If a file cannot fit that route, some
connections support a verified copy in storage available to the agent. MVO never
publishes a public download link, sends a browser path as a substitute for file
contents, or automatically retries a chat through a different route after submission.

| Connection | Native handoff | If a file cannot go directly |
| --- | --- | --- |
| [OpenClaw](OPENCLAW_PROVIDER.md) | Gateway chat attachments within its negotiated image, file and message limits | Verified shared agent workspace, for eligible Full managers only. |
| Codex | Write to the Codex file service, confirm metadata, then use a local image or file mention | Above the 45 MiB inline budget, require a verified shared path and Full management access. |
| Hermes | Native picture or file attachment and the returned file reference | Above the 256 MiB inline budget, require Full management access and a verified shared folder visible through Hermes Files. |
| Claude Code | Supported images, PDF and UTF-8 text within the adapter's limits | Only a manager with Edit access and a readable workspace can share other originals. The SDK starts asynchronously; MVO does not claim a confirmed turn on its behalf. |
| [Agent Zero](AGENT_ZERO_PROVIDER.md) | Native JSON file attachments, 24 MiB combined per message | Checks the user log for every unique upload name. No shared directory assumed. |
| [Letta](LETTA_PROVIDER.md) | Native images: up to 4 original PNG, JPEG or WebP files, 8 MiB combined | Other files block sending. No automatic import to shared memory. |
| [Paperclip](PAPERCLIP_PROVIDER.md) | Native multipart upload: up to 10 nonempty files under 10 MiB each | Checks SHA-256, uploader, chat and final comment bindings. No automatic resend. |
| [nanobot](NANOBOT_PROVIDER.md) | WebUI binary uploads: gateway policy (default 4 documents/images, 6 MiB each, 24 MiB total; MVO buffers up to 64 MiB per file) plus 1 MP4, WebM or MOV (20 MiB) | No shared directory assumed. Empty files, ZIP, 3D models and other unsupported types block sending. |
| MausBot | Native file upload up to 100 MiB, images up to 10 MiB each and 40 MiB total | Reject larger batches before sending. No shared-folder access is assumed. |
| Legacy office bridge | Up to 50 MiB per file, subject to the particular agent's supported inputs | No unchecked shared path. Agents without attachment support cannot be sent a file. |

A transport may impose smaller limits. For example, a binary file encoded for a JSON
message also needs space for encoding and text. Attachment limits are separate from
audio transcription, workspace previews, and the Agent PC file browser.

## Where copies go

Uploads belong to the account that uploaded them. Unknown or active formats download
as files rather than opening as web pages. For a verified copy, MVO creates a random
private folder, verifies access using a marker before copying file contents, and
checks size and SHA-256. The file name may be sanitized and prefixed. The agent gets
a reference, not a second copy in the chat payload. If the destination cannot be
verified, MVO stops instead of sending just your text.

A shared workspace can also be accessible to other sessions, collaborators, or
tools with access to that workspace. Only send files you intend to share there.
Deleting from the Library does **not** revoke or remove copies already handed to
a provider or workspace. Manage those at their destination.

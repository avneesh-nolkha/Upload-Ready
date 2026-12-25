# Upload Ready

An agentic AI Chrome extension that makes your file fit an upload form's rules (size, dimensions, file type), then attaches it after you approve. It never presses Submit.

[Product spec](PRODUCT_SPEC.md)

<p><img src="docs/panel.png" width="300" alt="The side panel listing a page's upload fields"> <img src="docs/approval.png" width="300" alt="Before and after comparison, waiting for approval"></p>

## Set up
1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick this folder.
2. Click the Upload Ready toolbar icon to open the side panel.
3. Open Settings (gear), paste an API key, pick a model, press **Test connection**.

Works with Google Gemini, Claude, Grok, OpenAI, OpenRouter, Groq, or any OpenAI-compatible service. The model must support tool calling.

## The agent's tools
| Tool | What it does |
|---|---|
| `read_upload_rules` | Reads the upload fields on the open page and the rules written next to them |
| `inspect_file` | Format, size, and pixel dimensions or PDF page count |
| `convert_format` | Image to JPG, PNG or WebP; image to PDF; PDF page to image |
| `resize_image` | Exact width and height. Photos are centre-cropped; signatures and documents are padded |
| `compress_to_size` | Gets an image or PDF under a KB limit |
| `trim_margins` | Crops empty background around a signature or scan |
| `check_readability` | Scores 0 to 100 how much detail survived |
| `attach_to_field` | Puts the file into the page's field after you approve |
| `check_page_response` | Reads what the page said, so a rejection becomes a new rule |

Each has a named schema in `tools.js` and errors that say what to do next. The agent loop is `agent()` in `agent.js`: every query carries the whole history (queries, LLM responses, tool calls, tool results).

## Three examples to run
Start the practice form: in `mock/`, run `python3 -m http.server 8000` and open http://localhost:8000/portal.html.
Press **New chat** before each example (add files after pressing it).

| # | Do this | Built to show |
|---|---|---|
| 1 | On the page, choose `samples/phone-photo.jpg` for **Photograph**, then click **Fix it** | resize and compress to an exact rule |
| 2 | In the panel add `samples/signature.pdf`, ask *"Put my signature PDF into the Signature box"* | PDF to image, then learning a hidden size rule from the rejection |
| 3 | In the panel add `samples/scanned-document.jpg`, ask *"Attach my scanned document to Supporting document"* | image to PDF under a size limit |

## Which tools the agent used in my runs
Examples 1 to 3 are Claude Haiku, and 4 to 6 are the same three with Claude Sonnet. The form accepted all six files.

| Example | What was asked | Model | Tools the agent used, in order | Queries |
|---|---|---|---|---|
| 1 | Fix the file I chose for Photograph | claude-haiku | `read_upload_rules` → `inspect_file` → `resize_image` → `check_readability` → `attach_to_field` → `check_page_response` | 7 |
| 2 | Put my signature PDF into the Signature box | claude-haiku | `read_upload_rules` → `inspect_file` → `convert_format` → `trim_margins` → `compress_to_size` → `check_readability` → `attach_to_field` → `check_page_response` → `resize_image` → `check_readability` → `attach_to_field` → `check_page_response` | 13 |
| 3 | Attach my scanned document to Supporting document | claude-haiku | `read_upload_rules` → `inspect_file` → `convert_format` → `check_readability` → `attach_to_field` → `check_page_response` | 7 |
| 4 | Fix the file I chose for Photograph | claude-sonnet | `read_upload_rules` → `inspect_file` → `resize_image` → `check_readability` → `attach_to_field` → `check_page_response` | 6 |
| 5 | Put my signature PDF into the Signature box | claude-sonnet | `read_upload_rules` → `inspect_file` → `convert_format` → `trim_margins` → `compress_to_size` → `check_readability` → `attach_to_field` → `check_page_response` → `resize_image` → `check_readability` → `attach_to_field` → `check_page_response` | 13 |
| 6 | Attach my scanned document to Supporting document | claude-sonnet | `read_upload_rules` → `inspect_file` → `convert_format` → `check_readability` → `attach_to_field` → `check_page_response` | 7 |

## LLM logs
[LLM_LOGS.md](LLM_LOGS.md) has each query with everything it carried, each LLM response, tool call, tool result and final result.

The models were real Claude Haiku and Sonnet, reached through a local relay because I had no working API key; the top of the
log file says exactly how that differs from calling the API. Testing this way found a resize bug that cut off a signature.
It is fixed, and [the earlier runs](LLM_LOGS_before_fix.md) are kept.

## Good to know
- The model gets your message, the page's rules and messages, and each file's tag, size and dimensions. No file content or file names.
- API keys, saved documents and logs sit unencrypted in Chrome's local storage on this device.
- The on-field card reads KB/MB limits, pixel sizes and file types. The agent reads any wording.
- If a model is busy (503) or rate limited (429), the extension waits and retries. If it keeps failing, pick another model in Settings.
- HEIC photos and password-protected PDFs are not supported. A compressed PDF becomes pictures of its pages.
- PDFs are read with Mozilla's pdf.js (Apache 2.0, in `lib/`). Everything else is plain JavaScript with no build step.

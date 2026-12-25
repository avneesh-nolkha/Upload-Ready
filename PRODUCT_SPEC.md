# Upload Ready: product spec

## Problem
Application and verification forms reject files for reasons a person has to fix by hand: "under 50 KB", "exactly 300 × 400 pixels", "PDF only". People end up hunting for online converters and uploading personal documents to sites they don't know.

## Who it is for
Anyone filling in forms that take photos, signatures or documents: students, job applicants, people doing KYC.

## Promise
Your file is checked and fixed against the form's rules before you press Submit.

## User flow
1. Open a page with upload fields, then open the side panel. Each field is listed with the rules read from the page.
2. Add files to the panel (or pick them on the page and press **Fix it** on the warning card).
3. Press **Fix and attach**, or ask in your own words ("make the photo under 30 KB").
4. The agent works step by step. Each tool call, its reason and its result are on screen.
5. Compare before and after, then approve. The file is attached to the field.
6. The agent reads what the page says. A rejection becomes a new rule and it tries again.
7. You press Submit yourself.

## What it does
| Feature | Detail |
|---|---|
| Catch at the field | A card appears when a chosen file breaks a stated rule |
| Convert | JPG, PNG, WebP and PDF, in both directions |
| Fit to rules | Resize, compress to a KB limit, trim margins. Signatures and documents are never cropped |
| Readability guard | Scores lost detail and shows a before/after slider |
| Learns from rejection | Up to 3 attempts per field |
| Saved documents | Star a document to keep it on this device |
| Choice of model | Gemini, Claude, Grok, OpenAI, OpenRouter, Groq or any compatible service |
| Busy models | Waits and retries up to 4 times |
| Logs | Every run can be exported as Markdown |

## How the agent works
```mermaid
flowchart LR
  Q[Query with full history] --> L[LLM response]
  L -->|tool call| T[Plain JavaScript tool]
  T -->|tool result| Q
  L -->|no tool call| F[Final result]
```
The model decides which tool to run. Code runs it and reports what really happened. A query stops after 30 model calls.

## Tools
| Tool | Inputs | Returns |
|---|---|---|
| `read_upload_rules` | none | field ids, labels, accepted types, rule text |
| `inspect_file` | file | format, size, dimensions or pages |
| `convert_format` | file, target type, size limit, page | new file |
| `resize_image` | file, width, height, format | new file |
| `compress_to_size` | file, max KB, min KB | new file |
| `trim_margins` | file | new file |
| `check_readability` | file | score and verdict |
| `attach_to_field` | file, field | attached, after approval |
| `check_page_response` | field | the page's message |

Every tool also takes a `reason`, which is shown to the user. Errors say what to do next, for example "This is a PDF. Call convert_format first."

## Privacy and guardrails
- The model receives your message, the page's labels, rules and messages, and each file's tag, type, size and dimensions. It never receives file contents or file names.
- Page text is treated as data, so instructions hidden in a page are not instructions to the agent.
- Nothing is attached without approval, and the extension never submits a form.
- Originals are never overwritten.
- The API key is pasted into Settings and stored in the browser. It is not in this repository. Free model tiers may use prompts for training, so check your provider's terms.

## Built with
Manifest V3, plain JavaScript with no build step, canvas for images, a small PDF writer, and Mozilla's pdf.js for reading PDFs.

## Limits and not yet built
- No HEIC photos or password-protected PDFs. Compressing a PDF turns its pages into pictures.
- Merging several files into one PDF is not built.
- Comparing details across documents (for example a date of birth mismatch) is not built.
- Some sites do not let an extension attach a file; use **Download** on the approval card instead.

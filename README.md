# 📖 WordBuddy

A tiny website that helps young children read. When a child hits a word they
don't know, they **press and hold one big button** (or hold the **space bar**),
wait for a friendly **ding**, and **spell the word out loud**. WordBuddy then:

1. figures out the word,
2. spells it back,
3. says how to pronounce it, and
4. gives a very short, easy-to-understand definition —

all read aloud through the speakers, with a **🔊 Hear it again** button to replay.

It's a single static page. No server, no build step.

## Run it

Because it uses the microphone and Web Crypto, it must be served over
`http://localhost` or `https://` (not opened as a `file://`).

```bash
cd wordbuddy
python3 -m http.server 8000
# then open http://localhost:8000
```

Any static host works for real deployment (GitHub Pages, Netlify, Vercel,
Cloudflare Pages, S3…). Use **HTTPS** in production so the microphone is allowed.

## First-time setup

A grown-up enters a **Claude API key** (`sk-ant-…`) once. Get one at
<https://console.anthropic.com/settings/keys>. The ⚙️ button signs out and
forgets the key.

## How the key is stored ("encrypted cookie")

The goal is to defeat naive info-stealers/scanners that grep cookies and
local storage for `sk-ant-…` patterns.

- A random **AES-GCM 256** key is generated and stored in **IndexedDB as a
  non-extractable `CryptoKey`** — JavaScript can use it to decrypt but cannot
  read the raw bytes out.
- The API key is encrypted with it; only the **`iv.ciphertext`** (random-looking
  base64) is written to the **`wb` cookie** (`SameSite=Strict`, `Secure` on
  HTTPS).

A scanner reading the cookie sees only random bytes, and the decryption key
can't be exported. This is obfuscation/hardening, **not** a guarantee against an
attacker with full code execution in the page.

## How it works (tech)

| Need | Tech |
|------|------|
| Hear the child spell | Web Speech API (`SpeechRecognition`) — no audio upload |
| "Ready" chime | Web Audio API oscillator (no asset files) |
| Look up + define the word | Claude (`claude-haiku-4-5`) called directly from the browser |
| Speak the answer | Web Speech API (`SpeechSynthesis`) |
| Mic permission | `getUserMedia` with explicit allow / blocked / no-device states |

The Claude call uses the `anthropic-dangerous-direct-browser-access` header so
it works without a backend. (Trade-off: the key lives on the device. Fine for a
personal/family install; for a public deployment, proxy the call through a small
server instead.)

## Browser support

Needs the Web Speech API. Works in **Chrome, Edge, and Safari**. Firefox does
not support `SpeechRecognition` yet — WordBuddy shows a friendly message there.

## Files

- `index.html` — markup and screens
- `styles.css` — kid-friendly styling
- `app.js` — key vault, mic gate, listening, Claude lookup, speak-back

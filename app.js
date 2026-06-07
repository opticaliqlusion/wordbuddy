/* WordBuddy — a tiny reading helper for kids.
 * Everything runs in the browser. The Claude API key is encrypted at rest
 * (AES-GCM, non-extractable key in IndexedDB) and the ciphertext lives in a
 * cookie so naive "sk-ant-" scanners find nothing useful.
 */
(() => {
  "use strict";

  // ----------------------------------------------------------------------- //
  //  Tiny DOM helpers                                                        //
  // ----------------------------------------------------------------------- //
  const $ = (id) => document.getElementById(id);
  const show = (el) => { if (el) el.hidden = false; };
  const hide = (el) => { if (el) el.hidden = true; };

  // ----------------------------------------------------------------------- //
  //  Encrypted key storage                                                   //
  //  - AES-GCM CryptoKey (non-extractable) kept in IndexedDB                  //
  //  - {iv, ciphertext} base64 kept in a cookie named "wb"                    //
  // ----------------------------------------------------------------------- //
  const KeyVault = (() => {
    const DB_NAME = "wordbuddy";
    const STORE = "keys";
    const KEY_ID = "aes";
    const COOKIE = "wb";

    function openDB() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    function idbGet(key) {
      return openDB().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const r = tx.objectStore(STORE).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }));
    }

    function idbPut(key, val) {
      return openDB().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }));
    }

    async function getCryptoKey() {
      let key = await idbGet(KEY_ID);
      if (!key) {
        key = await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false, // non-extractable: JS can use it but cannot read it out
          ["encrypt", "decrypt"]
        );
        await idbPut(KEY_ID, key);
      }
      return key;
    }

    const b64 = {
      enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))),
      dec: (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)),
    };

    function setCookie(value) {
      const oneYear = 60 * 60 * 24 * 365;
      const secure = location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${COOKIE}=${value}; Max-Age=${oneYear}; Path=/; SameSite=Strict${secure}`;
    }

    function readCookie() {
      const m = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=([^;]*)`));
      return m ? m[1] : null;
    }

    async function save(apiKey) {
      const key = await getCryptoKey();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        new TextEncoder().encode(apiKey)
      );
      setCookie(`${b64.enc(iv)}.${b64.enc(ct)}`);
    }

    async function load() {
      const cookie = readCookie();
      if (!cookie || !cookie.includes(".")) return null;
      try {
        const [ivB64, ctB64] = cookie.split(".");
        const key = await getCryptoKey();
        const pt = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: b64.dec(ivB64) },
          key,
          b64.dec(ctB64)
        );
        return new TextDecoder().decode(pt);
      } catch {
        return null; // tampered / key mismatch
      }
    }

    function clear() {
      document.cookie = `${COOKIE}=; Max-Age=0; Path=/; SameSite=Strict`;
    }

    return { save, load, clear };
  })();

  // ----------------------------------------------------------------------- //
  //  Audio: chime (Web Audio) + speech synthesis (TTS)                        //
  // ----------------------------------------------------------------------- //
  const Sound = (() => {
    let ctx;
    const ac = () => (ctx ||= new (window.AudioContext || window.webkitAudioContext)());

    function tone(freq, start, dur, gainPeak = 0.18) {
      const c = ac();
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      osc.connect(gain).connect(c.destination);
      const t = c.currentTime + start;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(gainPeak, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }

    // a friendly two-note "ready!" ding
    const chimeReady = () => { ac().resume?.(); tone(660, 0, 0.16); tone(990, 0.12, 0.22); };
    // a soft low "got it / stopped" blip
    const chimeStop = () => { tone(440, 0, 0.14, 0.12); };
    // an "oops" descending pair
    const chimeOops = () => { tone(400, 0, 0.18, 0.14); tone(300, 0.14, 0.22, 0.14); };

    return { chimeReady, chimeStop, chimeOops, unlock: () => ac().resume?.() };
  })();

  const Speech = (() => {
    const synth = window.speechSynthesis;
    let voice = null;

    function pickVoice() {
      if (!synth) return;
      const voices = synth.getVoices();
      // Prefer a clear English voice; fall back to anything English.
      voice =
        voices.find((v) => /en[-_]US/i.test(v.lang) && /female|samantha|zira|google/i.test(v.name)) ||
        voices.find((v) => /^en/i.test(v.lang)) ||
        voices[0] || null;
    }
    if (synth) {
      pickVoice();
      synth.onvoiceschanged = pickVoice;
    }

    function say(text, { rate = 0.92, pitch = 1.05 } = {}) {
      return new Promise((resolve) => {
        if (!synth) return resolve();
        const u = new SpeechSynthesisUtterance(text);
        if (voice) u.voice = voice;
        u.rate = rate;
        u.pitch = pitch;
        u.onend = resolve;
        u.onerror = resolve;
        synth.speak(u);
      });
    }

    const cancel = () => synth && synth.cancel();
    return { say, cancel, available: !!synth };
  })();

  // ----------------------------------------------------------------------- //
  //  Speech recognition (listening to the child spell)                        //
  // ----------------------------------------------------------------------- //
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  // ----------------------------------------------------------------------- //
  //  Claude lookup                                                           //
  // ----------------------------------------------------------------------- //
  async function lookupWord(apiKey, heard, withDefinition) {
    const base =
      "You help a young child (age 5-8) who is learning to read. The child " +
      "spoke into a microphone trying to spell or say a single word, and a " +
      "speech recognizer produced a rough transcript. Work out the single " +
      "most likely word they meant. Reply with ONLY a JSON object, no prose, ";
    const system = withDefinition
      ? base +
        "with exactly these keys: " +
        '{"word": the word in lowercase, ' +
        '"meaning": an extremely short definition, one short sentence, using only ' +
        "very easy words a young child knows}. " +
        "Keep the meaning as short as possible. " +
        "If you truly cannot guess a word, set both values to an empty string."
      : base +
        'with exactly one key: {"word": the word in lowercase}. ' +
        'If you truly cannot guess a word, set it to an empty string.';

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: "claude-haiku-4-5-20251001",
        max_tokens: 400,
        system,
        messages: [{ role: "user", content: `The recognizer heard: "${heard}"` }],
      }),
    });

    if (!res.ok) {
      let detail = "";
      try { detail = (await res.json())?.error?.message || ""; } catch {}
      const err = new Error(detail || `Claude error ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    const text = (data.content || []).map((b) => b.text || "").join("").trim();
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("Could not understand the reply.");
    return JSON.parse(match[0]);
  }

  // ----------------------------------------------------------------------- //
  //  App controller                                                          //
  // ----------------------------------------------------------------------- //
  const App = (() => {
    let apiKey = null;
    let micGranted = false;        // permission confirmed (mic released to recognizer)
    let recognition = null;
    let lastError = "";            // last recognizer error, for friendly hints
    let isHolding = false;         // button/space currently down
    let isListening = false;       // recognizer actually running
    let transcript = "";
    let busy = false;              // looking up / speaking the result
    let lastResult = null;         // staged for the Repeat button
    let includeDefinition = localStorage.getItem("wb_def") === "1";

    // ---- screens ----
    const setupScreen = $("setup-screen");
    const mainScreen = $("main-screen");
    const micGate = $("mic-gate");
    const talkArea = $("talk-area");
    const talkBtn = $("talk-btn");
    const talkEmoji = $("talk-emoji");
    const talkLabel = $("talk-label");
    const resultEl = $("result");

    function setTalkState(state) {
      talkBtn.classList.remove("pressed", "listening", "thinking");
      if (state === "listening") {
        talkBtn.classList.add("pressed", "listening");
        talkEmoji.textContent = "👂";
        talkLabel.textContent = "Listening…";
        talkBtn.setAttribute("aria-pressed", "true");
      } else if (state === "thinking") {
        talkBtn.classList.add("thinking");
        talkEmoji.textContent = "💭";
        talkLabel.textContent = "Thinking…";
        talkBtn.setAttribute("aria-pressed", "false");
      } else {
        talkEmoji.textContent = "🦉";
        talkLabel.innerHTML = "Hold&nbsp;&amp;&nbsp;spell";
        talkBtn.setAttribute("aria-pressed", "false");
      }
    }

    // ===================== Setup / key flow ===================== //
    async function start() {
      if (!SR) {
        renderResult({
          word: "Oops",
          meaning:
            "This browser can't listen yet. Please open WordBuddy in Chrome, " +
            "Edge, or Safari.",
        }, { error: true, speak: false });
        show(mainScreen);
        hide(talkArea);
        return;
      }

      apiKey = await KeyVault.load();
      if (apiKey) {
        enterMain();
      } else {
        show(setupScreen);
      }
    }

    function bindSetup() {
      $("key-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const input = $("api-key");
        const errEl = $("key-error");
        const val = input.value.trim();
        hide(errEl);
        if (!/^sk-ant-/.test(val)) {
          errEl.textContent = "That doesn't look like a Claude key (it starts with sk-ant-).";
          show(errEl);
          return;
        }
        await KeyVault.save(val);
        apiKey = val;
        input.value = "";
        hide(setupScreen);
        enterMain();
      });
    }

    function enterMain() {
      show(mainScreen);
      Sound.unlock();
      gateMicrophone();
    }

    // ===================== Microphone permission ===================== //
    async function currentMicPermission() {
      if (!navigator.permissions?.query) return "prompt";
      try {
        const status = await navigator.permissions.query({ name: "microphone" });
        return status.state; // "granted" | "denied" | "prompt"
      } catch {
        return "prompt";
      }
    }

    async function gateMicrophone() {
      const state = await currentMicPermission();
      if (state === "granted") {
        await acquireMic(); // silent — already allowed
      } else if (state === "denied") {
        showMicGate("blocked");
      } else {
        showMicGate("prompt");
      }
    }

    function showMicGate(mode) {
      hide(talkArea);
      show(micGate);
      const title = $("mic-title");
      const msg = $("mic-message");
      const btn = $("mic-allow-btn");
      const hint = $("mic-hint");
      hide(hint);
      if (mode === "blocked") {
        title.textContent = "The microphone is blocked";
        msg.textContent = "A grown-up needs to turn it back on for WordBuddy.";
        btn.textContent = "Try again";
        hint.innerHTML =
          "Click the 🔒 or 🎤 icon in the address bar, choose " +
          "<b>Allow</b> for the microphone, then press <b>Try again</b>.";
        show(hint);
      } else {
        title.textContent = "Let's turn on the microphone";
        msg.textContent = "WordBuddy needs to hear you spell your word.";
        btn.textContent = "Turn on microphone";
      }
    }

    async function acquireMic() {
      try {
        // We only need getUserMedia to obtain/confirm the permission. We then
        // release the tracks immediately: SpeechRecognition captures the mic
        // itself, and a still-open MediaStream holding the microphone makes the
        // recognizer receive no audio (empty transcripts).
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        micGranted = true;
        hide(micGate);
        show(talkArea);
        return true;
      } catch (err) {
        // NotAllowedError (denied) vs NotFoundError (no device) etc.
        if (err && (err.name === "NotFoundError" || err.name === "OverconstrainedError")) {
          const title = $("mic-title");
          const msg = $("mic-message");
          title.textContent = "No microphone found";
          msg.textContent = "Please plug in or connect a microphone, then try again.";
          show(micGate);
          hide(talkArea);
        } else {
          showMicGate("blocked");
        }
        return false;
      }
    }

    function bindMicGate() {
      $("mic-allow-btn").addEventListener("click", async () => {
        Sound.unlock();
        await acquireMic();
      });
    }

    // ===================== Recording / listening ===================== //
    function beginHold() {
      if (busy || isHolding || talkArea.hidden) return;
      isHolding = true;
      Speech.cancel();
      hide(resultEl);

      recognition = new SR();
      recognition.lang = "en-US";
      recognition.interimResults = true;
      recognition.continuous = true;
      recognition.maxAlternatives = 1;
      transcript = "";
      lastError = "";

      recognition.onstart = () => {
        // We are truly ready to receive audio — chime now.
        isListening = true;
        Sound.chimeReady();
        setTalkState("listening");
        // If the child already let go during startup, stop right away.
        if (!isHolding) safeStopRecognition();
      };

      recognition.onresult = (e) => {
        let text = "";
        for (let i = 0; i < e.results.length; i++) {
          text += e.results[i][0].transcript + " ";
        }
        transcript = text.trim();
      };

      recognition.onerror = (e) => {
        isListening = false;
        lastError = e.error || "";
        if (e.error === "not-allowed" || e.error === "service-not-allowed") {
          isHolding = false;
          setTalkState("idle");
          showMicGate("blocked");
        }
        // "no-speech", "network", "aborted" are handled when we finish.
      };

      recognition.onend = () => {
        isListening = false;
        if (isHolding) {
          // ended unexpectedly while still held — leave as is; release handles it
          return;
        }
        finishHold();
      };

      try {
        recognition.start();
      } catch {
        isHolding = false;
      }
    }

    function safeStopRecognition() {
      try { recognition && recognition.stop(); } catch {}
    }

    function endHold() {
      if (!isHolding) return;
      isHolding = false;
      Sound.chimeStop();
      if (isListening) {
        safeStopRecognition(); // onend -> finishHold
      } else {
        finishHold();
      }
    }

    async function finishHold() {
      const heard = transcript.trim();
      if (!heard) {
        setTalkState("idle");
        Sound.chimeOops();
        let meaning = "Hold the button, wait for the ding, then spell your word out loud.";
        if (lastError === "network") {
          meaning = "I couldn't reach the internet to listen. Check the connection and try again.";
        } else if (lastError === "audio-capture") {
          meaning = "I couldn't get any sound from the microphone. Check it's plugged in and not muted.";
        }
        renderResult({ word: "I didn't hear that", meaning }, { error: true, speak: false });
        return;
      }
      await processWord(heard);
    }

    async function processWord(heard) {
      busy = true;
      setTalkState("thinking");
      try {
        const result = await lookupWord(apiKey, heard, includeDefinition);
        if (!result.word) {
          Sound.chimeOops();
          renderResult({
            word: "Hmm, try again",
            meaning: "I couldn't tell what word that was. Spell it slowly, one letter at a time.",
          }, { error: true, speak: false });
        } else {
          renderResult(result, { speak: true });
        }
      } catch (err) {
        Sound.chimeOops();
        if (err.status === 401) {
          renderResult({
            word: "Key problem",
            meaning: "The Claude key isn't working. A grown-up can fix it in Settings.",
          }, { error: true, speak: false });
        } else {
          renderResult({
            word: "Oops",
            meaning: "Something went wrong. Let's try that word again.",
          }, { error: true, speak: false });
        }
      } finally {
        busy = false;
        setTalkState("idle");
      }
    }

    // ===================== Result rendering + speaking ===================== //
    function speakResult(r) {
      Speech.cancel();
      const lines = [];
      if (r.word && r.meaning) {
        // Full format: name the word, then define it.
        lines.push(`The word is ${r.word}.`);
        lines.push(`It means, ${r.meaning}`);
      } else if (r.word) {
        // Word-only: just say the word by itself.
        lines.push(r.word);
      }
      // Speak sequentially so it doesn't run together.
      (async () => {
        for (const line of lines) await Speech.say(line);
      })();
    }

    function renderResult(r, { error = false, speak = false } = {}) {
      lastResult = speak ? r : null; // only real results are repeatable
      resultEl.className = "result" + (error ? " error" : "");
      resultEl.innerHTML = "";

      const add = (cls, html) => {
        if (!html) return;
        const d = document.createElement("div");
        d.className = cls;
        d.innerHTML = html;
        resultEl.appendChild(d);
      };

      add("word", escapeHtml(r.word || ""));
      if (r.meaning) add("meaning", escapeHtml(r.meaning));

      if (!error && lastResult) {
        const repeat = document.createElement("button");
        repeat.className = "again";
        repeat.type = "button";
        repeat.textContent = "🔊 Hear it again";
        repeat.addEventListener("click", () => speakResult(lastResult));
        resultEl.appendChild(repeat);
      }

      show(resultEl);
      if (speak) speakResult(r);
    }

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    // ===================== Input bindings ===================== //
    function bindTalkButton() {
      // Pointer (mouse + touch + pen) press-and-hold.
      talkBtn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        talkBtn.setPointerCapture?.(e.pointerId);
        beginHold();
      });
      const release = (e) => { if (e) e.preventDefault(); endHold(); };
      talkBtn.addEventListener("pointerup", release);
      talkBtn.addEventListener("pointercancel", release);
      talkBtn.addEventListener("lostpointercapture", () => endHold());

      // Spacebar press-and-hold (ignore auto-repeat).
      window.addEventListener("keydown", (e) => {
        if (e.code !== "Space" && e.key !== " ") return;
        if (e.repeat) return;
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        if (mainScreen.hidden || !micGate.hidden) return;
        e.preventDefault();
        beginHold();
      });
      window.addEventListener("keyup", (e) => {
        if (e.code !== "Space" && e.key !== " ") return;
        if (mainScreen.hidden) return;
        e.preventDefault();
        endHold();
      });
    }

    function bindSettings() {
      $("settings-btn").addEventListener("click", () => {
        if (confirm("Sign out and forget the Claude key on this device?")) {
          KeyVault.clear();
          location.reload();
        }
      });
    }

    function bindOptions() {
      const box = $("include-def");
      box.checked = includeDefinition;
      box.addEventListener("change", () => {
        includeDefinition = box.checked;
        localStorage.setItem("wb_def", includeDefinition ? "1" : "0");
      });
    }

    return { start, bindSetup, bindMicGate, bindTalkButton, bindSettings, bindOptions };
  })();

  // ----------------------------------------------------------------------- //
  //  Boot                                                                    //
  // ----------------------------------------------------------------------- //
  window.addEventListener("DOMContentLoaded", () => {
    App.bindSetup();
    App.bindMicGate();
    App.bindTalkButton();
    App.bindSettings();
    App.bindOptions();
    App.start();
  });
})();

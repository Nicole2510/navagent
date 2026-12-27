// Spoken drive announcements with the browser's built-in speech (Web Speech API).
// Runs entirely on the device: no API key, no cost, and nothing is sent to a server.

const VOICE_KEY = 'navagent.voice';

// True when this browser can speak
export const voiceSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

let chosen: SpeechSynthesisVoice | null = null;

/**
 * Picks the best English voice that runs on the device.
 * Online voices (e.g. Chrome's "Google US English") are skipped: they send the text to another company.
 * @returns The best local English voice, or null to use the browser's default.
 */
function pickVoice(): SpeechSynthesisVoice | null {
  const local = window.speechSynthesis.getVoices().filter((v) => v.localService && v.lang.toLowerCase().startsWith('en'));
  // Higher is better: Apple's downloadable Premium/Enhanced voices sound far more natural than the basic ones
  const score = (v: SpeechSynthesisVoice) =>
    (/premium/i.test(v.name) ? 4 : /enhanced/i.test(v.name) ? 3 : 0) + (v.lang === 'en-CA' ? 0.5 : v.lang.startsWith('en-US') ? 0.3 : 0) + (v.default ? 0.1 : 0);
  return local.sort((a, b) => score(b) - score(a))[0] ?? null;
}

// Voices load after the page does, so pick again whenever the list changes
if (voiceSupported) {
  chosen = pickVoice();
  window.speechSynthesis.addEventListener('voiceschanged', () => (chosen = pickVoice()));
}

// The user's last choice; voice is on by default
export function loadVoicePref(): boolean {
  return voiceSupported && localStorage.getItem(VOICE_KEY) !== 'off';
}

export function saveVoicePref(on: boolean) {
  localStorage.setItem(VOICE_KEY, on ? 'on' : 'off');
  if (!on) stopSpeaking();
}

// Queues one announcement: it plays after the current one finishes, so "Rerouting" is heard even when the new route
// arrives a moment later. Announcements are seconds apart, so the queue stays short; stopSpeaking() clears it.
export function speak(text: string) {
  if (!voiceSupported) return;
  const u = new SpeechSynthesisUtterance(text);
  if (chosen) {
    u.voice = chosen;
    u.lang = chosen.lang;
  } else {
    u.lang = 'en-CA';
  }
  u.rate = 1.05;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (voiceSupported) window.speechSynthesis.cancel();
}

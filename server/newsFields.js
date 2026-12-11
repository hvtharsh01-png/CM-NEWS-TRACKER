// A news item as the department sends it: Date, Topic/Subject, Link, Keywords, DPR ID.
// The matcher needs words it can look for in a portal's article. They come from three places, with no AI:
//   1. the operator's keywords, as typed;
//   2. the names and places of the Hindi topic. A Hindi word that also appears, spelt in English letters, in the title inside the
//      DPR link (गुमला ~ Gumla, खरोरा ~ Kharora) is a name, so it is looked for in both spellings;
//   3. the other telling words of the topic, which add to the evidence but cannot prove a match on their own.
// When the topic names the Chief Minister, the article has to name them too.
'use strict';
const { nfc, ist } = require('./util');

const CM_ALIASES = ['विष्णु देव साय', 'विष्णु देव साई', 'सीएम साय', 'सीएम साई', 'मुख्यमंत्री साय', 'मुख्यमंत्री श्री साय', 'Vishnu Deo Sai', 'Vishnu Dev Sai', 'Vishnu Deo Say', 'CM Sai', 'Chief Minister Sai'];
const CM_IN_TOPIC = /विष्णु\s*देव|मुख्यमंत्री\s+(श्री\s+)?(साय|साई)|सीएम\s+(साय|साई)|vishnu[\s-]*de[ov]|\bCM[\s-]+Sai\b|chief[\s-]+minister[\s-]+(shri[\s-]+)?sai\b/i;

const words = (s) => new Set(nfc(s).split(/\s+/).filter(Boolean));
// grammar, honorifics and the Chief Minister's name: never searched for
const HI_STOP = words(`में पर ने का के की को से और तथा एवं या है हैं था थे थी हो हुए हुआ हुई होगा होगी होंगे कर करने करें करेंगे किया किए की जताया जताई जताते गए गया गई लिया लिए दिया दिए रहा रहे रही
  यह वह इस उस इन उन एक दो तीन कई सभी अपने अपनी अपना साथ बाद पहले तक भी ही तो जो कि जब तब यहां वहां आज कल अब लेकर लेने देने मिला मिली रूप ओर द्वारा लिए वाले वाली वाला
  बनी बना बने नया नए नई श्री श्रीमती जी डॉ डा विष्णु देव साय साई मुख्यमंत्री सीएम प्रधानमंत्री मंत्री सरकार शासन`);
// everyday news words: evidence, but too common to identify a story
const HI_COMMON = words(`छत्तीसगढ़ छत्तीसगढ रायपुर भारत देश राज्य प्रदेश जिला जिले जिलों गांव ग्राम नगर शहर क्षेत्र विकास योजना योजनाओं कार्यक्रम आयोजन आयोजित अवसर संदेश आधार मूल विशेष लेख
  सड़क हादसे हादसा हादसों दुर्घटना मौत जनहानि शोक गहरा दुख दुःख व्यक्त जताया निधन घायल राहत सहायता दर्शन आशीर्वाद पूजा मंदिर धाम गुरु बाबा महाराज देवी भगवान जयंती समारोह महोत्सव
  शिक्षा उच्च स्वास्थ्य कृषि किसान किसानों महिला महिलाओं युवा युवाओं बच्चों छात्र समाज सामाजिक मानवता समरसता समान ज्ञान युग आगाज शुरुआत शुभारंभ लोकार्पण भूमिपूजन निर्माण
  करोड़ लाख रुपए रुपये हजार बड़ा बड़ी सौगात घोषणा बैठक निर्देश अधिकारी विभाग जनता लोगों नागरिक सेवा प्रयास पहल दिशा नया महत्वपूर्ण बधाई शुभकामनाएं शुभकामना मुलाकात सौजन्य भेंट सम्मान दिवस`);
const EN_STOP = words(`a an and are as at be by for from has have had he his her in into is it its of on or over that the their this to was were will with
  raipur chhattisgarh cg chief minister shri smt dr mr mrs ji vishnu deo dev sai say cm government govt state district article special news`);
const EN_COMMON = words(`accident road life lives loss grief deep expressed expresses paid pays obeisance sought seeks blessings blessing visited visits message basic foundation social harmony
  humanity knowledge new era dawn education higher self reliance development scheme schemes programme program occasion launched inaugurated inaugurates foundation stone crore lakh rupees
  health farmers farmer women youth students society meeting officials department people service greetings congratulates congratulated tribute tributes death condoles condolence dham baba guru maharaj temple mandir jayanti festival competence degree degrees`);

// ---- does a Hindi word sound like an English one? Both are reduced to their consonants.
const SOUND = { क: 'k', ख: 'k', ग: 'g', घ: 'g', ङ: 'n', च: 'c', छ: 'c', ज: 'j', झ: 'j', ञ: 'n', ट: 't', ठ: 't', ड: 'd', ढ: 'd', ण: 'n', त: 't', थ: 't', द: 'd', ध: 'd', न: 'n', प: 'p', फ: 'f', ब: 'b', भ: 'b', म: 'm', य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v', श: 's', ष: 's', स: 's', ह: 'h', 'ं': 'n', 'ँ': 'n' };
const squeeze = (s) => s.replace(/(.)\1+/g, '$1');
const soundHi = (w) => squeeze([...w.normalize('NFD')].map((ch) => SOUND[ch] || '').join(''));
const soundEn = (w) => squeeze(w.toLowerCase().replace(/ph/g, 'f').replace(/chh/g, 'c').replace(/ch/g, 'c').replace(/([kgjtdbs])h/g, '$1').replace(/w/g, 'v').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/z/g, 'j')
  .replace(/(?!^)y(?![aeiou])/g, '').replace(/[aeiou]/g, ''));
const sameSound = (hi, en) => { const a = soundHi(hi); const b = soundEn(en); return a.length >= 2 && b.length >= 2 && (a === b || (a.length >= 3 && b === `${a}s`)); };

// the English title that dprcg.gov.in puts at the end of its links
function titleFromLink(link) {
  let last = '';
  try { last = decodeURIComponent(new URL(link).pathname.replace(/\/+$/, '').split('/').pop() || ''); } catch { return ''; }
  const text = last.replace(/\.[a-z]{2,5}$/i, '').split(/[-_+\s–—]+/).filter(Boolean).join(' ');
  return /[A-Za-z]{3,}.* .*[A-Za-z]{3,}/.test(text) ? text : '';
}

const splitKeywords = (v) => [...new Set((Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,;\n|]+/)).map((x) => nfc(x).replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 20);
const hindiWords = (s) => nfc(s).split(/[^ऀ-ॣॱ-ॿ]+/).filter((w) => w.length >= 2);

// { date: 'YYYY-MM-DD', topic, link, keywords: [..] or 'a, b', dprId }  ->  the item the tracker saves and searches for
function buildItem(fields) {
  const date = String(fields.date || '').trim();
  const topic = nfc(fields.topic).replace(/\s+/g, ' ').trim();
  const link = String(fields.link || '').trim();
  const dprId = String(fields.dprId || '').trim().replace(/\s+/g, '-');
  const keywords = splitKeywords(fields.keywords);
  const bad = (message) => Object.assign(new Error(message), { status: 400 });
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(new Date(`${date}T06:00:00+05:30`).getTime()) || ist(new Date(`${date}T06:00:00+05:30`)).date !== date) throw bad('Date: choose a valid date.');
  if (topic.length < 10) throw bad('Topic/Subject is missing or too short.');
  if (link && !/^https?:\/\/\S+$/i.test(link)) throw bad('Link: paste the full web address, starting with http.');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,30}$/.test(dprId)) throw bad('DPR ID: use letters, digits and hyphens, for example DPR-530.');

  const english = titleFromLink(link);
  const enWords = english.split(/\s+/).filter((w) => /^[A-Za-z]{2,}$/.test(w) && !EN_STOP.has(w.toLowerCase()));
  const facts = [];
  const taken = new Set();
  const add = (label, aliases, { anchor = false, must = false } = {}) => {
    const key = label.toLowerCase();
    if (taken.has(key)) return;
    taken.add(key);
    facts.push({ label, aliases: [...new Set(aliases.filter(Boolean))], must, anchor });
  };

  const cm = CM_IN_TOPIC.test(`${topic} ${english}`);
  if (cm) add('Chief Minister Vishnu Deo Sai', CM_ALIASES, { must: true });
  // the operator's keywords ("गुमला / Gumla" gives two spellings of one keyword)
  for (const k of keywords) add(k, k.split('/').map((x) => x.trim()), { anchor: true });

  const used = new Set();
  let pairs = 0;
  const rest = [];
  const topicWords = [...new Set(hindiWords(topic))].filter((w) => !HI_STOP.has(w));
  for (const w of topicWords) {
    if (HI_COMMON.has(w)) { rest.push(w); continue; }
    // one English word, or two that make up one Hindi word (गुरुगद्दी ~ Guru Gaddi)
    let twin = enWords.find((e) => !EN_COMMON.has(e.toLowerCase()) && sameSound(w, e));
    if (!twin) { const i = enWords.findIndex((e, j) => enWords[j + 1] && sameSound(w, e + enWords[j + 1])); if (i >= 0) twin = `${enWords[i]} ${enWords[i + 1]}`; }
    if (twin) { pairs++; twin.split(' ').forEach((t) => used.add(t.toLowerCase())); add(w, [w, twin], { anchor: true }); } else rest.push(w);
  }
  const named = () => facts.filter((f) => f.anchor && !keywords.includes(f.label)).length;
  // fewer than two spelling pairs (no link, or words that were translated): the longest uncommon words count as names too
  if (named() < 2) for (const w of rest.filter((x) => !HI_COMMON.has(x)).sort((a, b) => b.length - a.length).slice(0, 3 - named())) { add(w, [w], { anchor: true }); rest.splice(rest.indexOf(w), 1); }
  // names in the English title that the Hindi words did not cover (for portals that write in English)
  const enNames = enWords.filter((e) => e.length >= 4 && /^[A-Z]/.test(e) && !EN_COMMON.has(e.toLowerCase()) && !used.has(e.toLowerCase()));
  if (!topicWords.length) {
    const own = topic.split(/[^A-Za-z]+/).filter((w) => w.length >= 4 && !EN_STOP.has(w.toLowerCase()));
    for (const w of [...new Set(own)].slice(0, 10)) add(w, [w], { anchor: !EN_COMMON.has(w.toLowerCase()) });
  }
  for (const w of rest.slice(0, 6)) add(w, [w]);
  // English supporting words, grouped so that they do not outnumber the Hindi ones
  const enCommon = [...new Set(enWords.map((w) => w.toLowerCase()).filter((w) => EN_COMMON.has(w) && w.length >= 4))];
  if (topicWords.length && enCommon.length) add('Same subject in English', enCommon.slice(0, 8));
  for (const e of [...new Set(enNames)].slice(0, 2)) add(e, [e], { anchor: true });

  const anchors = facts.filter((f) => f.anchor);
  if (!anchors.length) throw bad('Add at least one keyword (a name or a place) so this news can be recognised.');
  // How many of the names an article must carry. Keywords copied as a label ("GUMLA ACCIDENT") rarely occur, so they do not raise it.
  const names = anchors.filter((f) => !keywords.includes(f.label)).length || anchors.length;
  const anchorsNeeded = names >= 2 ? 2 : 1;
  return {
    code: dprId, title: keywords.join(', ') || dprId, headline: topic, text: english ? `${topic}. ${english}` : topic, url: link,
    issuedAt: `${date}T06:00:00+05:30`, mustRule: 'all', anchorsNeeded, keywords, facts,
    weak: !cm && !pairs, // nothing but everyday words to go by: the matcher is more careful (match.js)
  };
}

module.exports = { buildItem, splitKeywords, titleFromLink, sameSound };

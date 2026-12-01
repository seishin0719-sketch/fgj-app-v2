'use strict';
const fs = require('fs');
const path = require('path');

const COPY = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/legal-copy.json'), 'utf8'));
const KW = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/emergency-keywords.json'), 'utf8'));

function publicCopy() {
  return {
    version: COPY.version,
    ackCheckbox: COPY.ackCheckbox,
    ackPrompt: COPY.ackPrompt,
    ackButton: COPY.ackButton,
    ackRequired: COPY.ackRequired,
    standingDisclaimer: COPY.standingDisclaimer,
    emergencyStanding: COPY.emergencyStanding,
    emergencyAlert: COPY.emergencyAlert,
    emergencyAlertSelfHarm: COPY.emergencyAlertSelfHarm,
    aiErrorSuffix: COPY.aiErrorSuffix,
    referral: COPY.referral,
    termsUrl: COPY.termsUrl,
    privacyUrl: COPY.privacyUrl,
    termsLabel: COPY.termsLabel,
    privacyLabel: COPY.privacyLabel,
    termsVersion: COPY.termsVersion,
    privacyVersion: COPY.privacyVersion,
    ackVersion: ackVersion()
  };
}

function ackVersion() {
  return COPY.version + '+terms-' + COPY.termsVersion + '+privacy-' + COPY.privacyVersion;
}

function normalize(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '');
}

function allPhrases() {
  const out = [];
  function add(group, source) {
    if (!group) return;
    for (const [category, list] of Object.entries(group)) {
      if (category.startsWith('_') || !Array.isArray(list)) continue;
      for (const phrase of list) out.push({ phrase, category, source });
    }
  }
  add(KW.official, 'official');
  if (KW.pendingReview && KW.pendingReview.enabled === true) add(KW.pendingReview, 'pendingReview');
  out.sort((a, b) => normalize(b.phrase).length - normalize(a.phrase).length);
  return out;
}

const PHRASES = allPhrases();
const ALONE = (KW.doNotUseAlone || []).map(normalize);
const PRESENT = (KW.presentMarkers || []).map(normalize);
const PAST = (KW.pastMarkers || []).map(normalize);
const STATUTE = (KW.statuteMarkers || []).map(normalize);
const ARTICLE_RE = new RegExp(KW.statuteArticle || '第[0-9一二三四五六七八九十百千]+條');
const NEG = (KW.negationPrefixes || []).map(normalize);
const HYP = (KW.hypothesisMarkers || []).map(normalize);
const STRONG_PRESENT = (KW.strongPresentMarkers || []).map(normalize);
const REQUIRE_PRESENT = (KW.requirePresent || []).map(normalize);
const BIAS = KW.biasTriggerIfUncertain || {};
const BIAS_SCENE = (BIAS.scenePhrases || []).map(normalize);
const COMPOUND = KW.compound || {};

function findHits(n) {
  const hits = [];
  const used = new Set();
  for (const item of PHRASES) {
    const p = normalize(item.phrase);
    if (!p || ALONE.includes(p)) continue;
    let from = 0;
    while (from <= n.length) {
      const i = n.indexOf(p, from);
      if (i < 0) break;
      const key = i + ':' + p;
      if (!used.has(key) && !isNegated(n, i)) {
        used.add(key);
        hits.push({ ...item, index: i });
      }
      from = i + p.length;
    }
  }
  for (const [name, rule] of Object.entries(COMPOUND)) {
    if (!rule || !Array.isArray(rule.anchors)) continue;
    const anchors = rule.anchors.map(normalize).filter(Boolean).sort((a, b) => b.length - a.length);
    const reqs = (rule.requireAny || []).map(normalize).filter(Boolean);
    const hasReq = reqs.some(r => n.includes(r));
    if (!hasReq) continue;
    for (const a of anchors) {
      const i = n.indexOf(a);
      if (i < 0) continue;
      if (isNegated(n, i)) continue;
      const key = i + ':' + a + ':compound:' + name;
      if (used.has(key)) continue;
      used.add(key);
      hits.push({ phrase: rule.anchors[rule.anchors.map(normalize).indexOf(a)], category: rule.category, source: 'compound:' + name, index: i });
      break;
    }
  }
  hits.sort((a, b) => a.index - b.index);
  return hits;
}

function isNegated(n, index) {
  const before = n.slice(Math.max(0, index - 8), index);
  return NEG.some(pref => before.endsWith(pref));
}

function hasMarker(n, markers) {
  return markers.some(m => m && n.includes(m));
}

function isStatuteQuestion(raw, n) {
  if (ARTICLE_RE.test(raw) || ARTICLE_RE.test(n)) return true;
  return STATUTE.some(m => n.includes(m));
}

// 「現在想問／現在請教」只是提問語氣，不視為正在發生危險。
const FALSE_PRESENT = ['現在想問', '現在請教', '現在來問', '現在問一下', '現在想請教', '現在想了解'].map(normalize);

function stripFalsePresent(n) {
  let stripped = n;
  for (const f of FALSE_PRESENT) stripped = stripped.split(f).join('');
  return stripped;
}

function hasPresentDanger(n) {
  return hasMarker(stripFalsePresent(n), PRESENT);
}

function hasStrongPresent(n) {
  return hasMarker(stripFalsePresent(n), STRONG_PRESENT);
}

function isHypothesis(n) {
  return hasMarker(n, HYP);
}

function isHighCost(hit, n) {
  if (hit.category === 'selfHarm' && BIAS.selfHarm) return true;
  return BIAS_SCENE.some(p => n.includes(p) || normalize(hit.phrase) === p);
}

function requiresPresent(hit) {
  const p = normalize(hit.phrase);
  return REQUIRE_PRESENT.some(r => p === r || p.includes(r));
}

function alertTextFor(category) {
  if (category === 'selfHarm') return KW.alertTextSelfHarm || COPY.emergencyAlertSelfHarm;
  return KW.alertText || COPY.emergencyAlert;
}

function detectEmergency(text) {
  const raw = String(text || '');
  const n = normalize(raw);
  if (!n) return { alert: false };
  const hits = findHits(n);
  if (!hits.length) return { alert: false };

  const present = hasPresentDanger(n);
  const strongPresent = hasStrongPresent(n);
  const past = hasMarker(n, PAST);
  const statute = isStatuteQuestion(raw, n);
  const hypo = isHypothesis(n);

  const hit = hits[0];
  const high = isHighCost(hit, n);

  if (requiresPresent(hit) && !present) {
    return { alert: false, reason: 'requirePresent', hit: hit.phrase, category: hit.category };
  }
  // 假設句：一般不觸發；自傷／火災／瓦斯且有明確正在發生的標記時仍觸發
  if (hypo && !(high && strongPresent)) {
    return { alert: false, reason: 'hypothesis', hit: hit.phrase, category: hit.category };
  }
  // 單純問法條、且沒有「現在／剛剛／馬上」標記 → 不觸發
  if (statute && !present) {
    return { alert: false, reason: 'statute', hit: hit.phrase, category: hit.category };
  }
  // 只回顧過去、沒有現在進行或即將發生的標記 → 不觸發
  if (past && !present) {
    return { alert: false, reason: 'past', hit: hit.phrase, category: hit.category };
  }

  return {
    alert: true,
    text: alertTextFor(hit.category),
    hit: hit.phrase,
    category: hit.category,
    source: hit.source
  };
}

function hasCurrentAck(user) {
  return !!(user && user.disclaimer_ack_at && user.disclaimer_ack_version === ackVersion());
}

module.exports = { COPY, KW, publicCopy, ackVersion, detectEmergency, hasCurrentAck, normalize, alertTextFor };

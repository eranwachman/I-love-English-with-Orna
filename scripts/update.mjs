// Fetches the channel's public RSS feed and merges new videos into data/videos.json.
// No API key needed. The feed only lists the newest ~15 videos, so we keep
// everything we've ever seen and add to it on every run.
import { readFile, writeFile, mkdir } from "node:fs/promises";

const CHANNEL_ID = "UCbgeglwVGEgYHdiXUxcmBoA"; // @AlfieForKids
const FEED = `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL_ID}`;
const FILE = new URL("../data/videos.json", import.meta.url);

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
   .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const pick = (xml, re) => (xml.match(re) || [])[1] || "";

const CHARS_FILE = new URL("../data/characters.json", import.meta.url);

// Animals that can become a new "friend". A new friend is only created when the
// animal is clearly the subject of the title ("The little mouse", "Rabbit sings ...").
// If it is not clear, the video goes to the default character (Alfie).
const ANIMALS = [
  ["Mouse", "🐭", "mouse|mice"], ["Rabbit", "🐰", "rabbit|bunny"], ["Bear", "🐻", "bear"], ["Duck", "🦆", "duck|duckling"],
  ["Frog", "🐸", "frog"], ["Bird", "🐦", "bird"], ["Lion", "🦁", "lion"], ["Elephant", "🐘", "elephant"],
  ["Monkey", "🐵", "monkey"], ["Pig", "🐷", "pig|piglet"], ["Cow", "🐮", "cow"], ["Horse", "🐴", "horse|pony"],
  ["Sheep", "🐑", "sheep|lamb"], ["Turtle", "🐢", "turtle"], ["Tiger", "🐯", "tiger"], ["Giraffe", "🦒", "giraffe"],
  ["Panda", "🐼", "panda"], ["Owl", "🦉", "owl"], ["Fish", "🐟", "fish"], ["Penguin", "🐧", "penguin"],
  ["Snake", "🐍", "snake"], ["Butterfly", "🦋", "butterfly"], ["Bee", "🐝", "bee"], ["Chicken", "🐔", "chicken|hen"],
  ["Goat", "🐐", "goat"], ["Wolf", "🐺", "wolf"], ["Squirrel", "🐿️", "squirrel"], ["Hedgehog", "🦔", "hedgehog"],
  ["Dolphin", "🐬", "dolphin"], ["Zebra", "🦓", "zebra"], ["Kangaroo", "🦘", "kangaroo"], ["Koala", "🐨", "koala"],
  ["Dragon", "🐲", "dragon"], ["Unicorn", "🦄", "unicorn"], ["Robot", "🤖", "robot"],
];
const PALETTE = ["#35e08a", "#f5b700", "#8b5cf6", "#ff6b6b", "#2dd4bf", "#a3e635", "#fb7185"];
const SUBJECT = (w) => new RegExp(
  "^(?:(?:the|a|little|baby|tiny|big|small)\\s+)*(?:" + w + ")\\b|\\b(?:" + w + ")\\s+(?:is|sings|can|says|and|likes|loves|wants|goes|plays|has|wakes)\\b", "i");

let reg = { default: "general", characters: [], overrides: {} };
try { reg = JSON.parse(await readFile(CHARS_FILE, "utf8")); } catch {}

function classify(v) {
  if (reg.overrides?.[v.id]) return reg.overrides[v.id];
  // earliest mention among known characters wins
  let best = null;
  for (const c of reg.characters) {
    const m = new RegExp(c.match, "i").exec(v.title);
    if (m && (!best || m.index < best.index)) best = { key: c.key, index: m.index };
  }
  if (best) return best.key;
  // new character? only if an animal is clearly the subject of the title
  for (const [name, emoji, words] of ANIMALS) {
    if (SUBJECT(words).test(v.title)) {
      const key = name.toLowerCase();
      if (!reg.characters.some((c) => c.key === key)) {
        reg.characters.push({
          key, name, emoji, color: PALETTE[reg.characters.length % PALETTE.length],
          face: v.id, origin: "50% 42%", match: "\\b(?:" + words + ")\\b",
        });
        reg.characters.sort((a, b) => (a.key === reg.default) - (b.key === reg.default)); // keep General last
        console.log("New character: " + name + " (from \"" + v.title + "\")");
      }
      return key;
    }
  }
  return reg.default || "general";
}

// YouTube sometimes rejects requests from GitHub runner IPs (404/429/5xx), usually briefly.
// Retry a few times; if the feed stays unavailable, skip this run instead of failing the
// workflow, so the site still deploys and the next scheduled run tries again.
async function fetchFeed(attempts = 4) {
  let last = "";
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(FEED, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (res.ok) return await res.text();
      last = `status ${res.status}`;
    } catch (err) {
      last = String(err?.cause?.code || err?.message || err);
    }
    console.log(`Feed attempt ${i}/${attempts} failed (${last})`);
    if (i < attempts) await new Promise((r) => setTimeout(r, 5000 * i));
  }
  console.log(`::warning::YouTube feed unavailable (${last}); keeping existing data.`);
  return null;
}

const xml = await fetchFeed();
if (xml === null) process.exit(0);

const fresh = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
  id: pick(e, /<yt:videoId>([^<]+)/),
  title: decode(pick(e, /<title>([^<]*)/)),
  published: pick(e, /<published>([^<]+)/),
  description: decode(pick(e, /<media:description>([^<]*)/)),
}));

let existing = { channel: {}, videos: [] };
try { existing = JSON.parse(await readFile(FILE, "utf8")); } catch {}

const byId = new Map(existing.videos.map((v) => [v.id, v]));
for (const v of fresh) if (v.id) byId.set(v.id, { ...byId.get(v.id), ...v });

const videos = [...byId.values()].sort((a, b) => b.published.localeCompare(a.published));
for (const v of [...videos].reverse()) v.character = classify(v); // oldest first so a new friend's picture comes from their first video
const next = {
  default: reg.default,
  characters: reg.characters.map(({ match, ...c }) => c),
  channel: {
    id: CHANNEL_ID,
    name: pick(xml, /<author>\s*<name>([^<]+)/) || existing.channel.name || "Alfie For Kids",
    url: "https://www.youtube.com/@AlfieForKids",
  },
  videos,
};

// Save the character registry (new friends found above are added to it).
await writeFile(CHARS_FILE, JSON.stringify(reg, null, 2) + "\n");

// Only rewrite when something changed, so the workflow doesn't make empty commits.
const before = JSON.stringify(existing);
const after = JSON.stringify(next);
if (before === after) {
  console.log(`No change (${videos.length} videos).`);
} else {
  await mkdir(new URL("../data/", import.meta.url), { recursive: true });
  await writeFile(FILE, JSON.stringify(next, null, 2) + "\n");
  console.log(`Updated: ${videos.length} videos (${videos.length - existing.videos.length} new).`);
}

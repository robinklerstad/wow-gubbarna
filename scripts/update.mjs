// Hämtar level m.m. för alla karaktärer i characters.json från Blizzards API
// och skriver resultatet till data.json. Körs av GitHub Actions (Node 20+, inga beroenden).
//
// Forever-API:t är inte officiellt dokumenterat ännu. Om Blizzard ändrar namespace
// eller sökväg, justera NAMESPACE / profileUrl nedan.

import { readFile, writeFile } from 'node:fs/promises';

const REGION = process.env.BLIZZARD_REGION || 'eu';
const LOCALE = process.env.BLIZZARD_LOCALE || 'en_GB';
const NAMESPACE = `profile-forever-${REGION}`;
const CLIENT_ID = process.env.BLIZZARD_CLIENT_ID;
const CLIENT_SECRET = process.env.BLIZZARD_CLIENT_SECRET;

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('Saknar BLIZZARD_CLIENT_ID eller BLIZZARD_CLIENT_SECRET (lägg in dem som repo secrets).');
  process.exit(1);
}

const slug = (name) => name.trim().toLowerCase().replace(/\s+/g, '-');
const profileUrl = (s) =>
  `https://${REGION}.api.blizzard.com/profile/wow/character/${encodeURIComponent(s)}?namespace=${NAMESPACE}&locale=${LOCALE}`;

async function getToken() {
  const res = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`Token-fel: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

const pickName = (v) => (v && typeof v === 'object' ? v.name ?? null : v ?? null);

async function getJson(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

const subUrl = (s, sub) =>
  `https://${REGION}.api.blizzard.com/profile/wow/character/${encodeURIComponent(s)}/${sub}?namespace=${NAMESPACE}&locale=${LOCALE}`;

// Professions: hanterar både "tiers"-formatet (retail) och platt format (classic).
function parseProfessions(json) {
  const list = [...(json?.primaries ?? []), ...(json?.secondaries ?? [])];
  return list.map((p) => {
    const tier = Array.isArray(p.tiers) && p.tiers.length ? p.tiers[p.tiers.length - 1] : p;
    return {
      name: pickName(p.profession) ?? pickName(tier.tier) ?? '?',
      skill: tier.skill_points ?? null,
      max: tier.max_skill_points ?? null,
      primary: (json?.primaries ?? []).includes(p),
    };
  });
}

// Avatar: tar "avatar" om den finns, annars första bilden.
function parseAvatar(json) {
  const assets = json?.assets ?? [];
  return (assets.find((a) => a.key === 'avatar') ?? assets[0])?.value ?? json?.avatar_url ?? null;
}

async function main() {
  const chars = JSON.parse(await readFile('characters.json', 'utf8'));
  let previous = {};
  try { previous = JSON.parse(await readFile('data.json', 'utf8')).characters ?? {}; } catch {}

  const token = await getToken();
  const out = {};

  for (const c of chars) {
    const s = slug(c.name);
    try {
      const res = await fetch(profileUrl(s), { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 404) {
        // Syns först från level 10 och efter att karaktären loggat ut.
        out[s] = { ...(previous[s] ?? {}), status: 'notfound' };
        console.log(`${c.name}: hittades inte (404)`);
        continue;
      }
      if (!res.ok) throw new Error(`${res.status}`);
      const p = await res.json();
      out[s] = {
        status: 'ok',
        level: p.level ?? null,
        class: pickName(p.character_class),
        race: pickName(p.race),
        faction: pickName(p.faction),
        guild: pickName(p.guild),
        itemLevel: p.equipped_item_level ?? null,
        lastLogin: p.last_login_timestamp ?? null,
      };
      // Professions och avatar är frivilliga: misslyckas de behålls senast kända värden.
      const [prof, media] = await Promise.allSettled([
        getJson(subUrl(s, 'professions'), token),
        getJson(subUrl(s, 'character-media'), token),
      ]);
      out[s].professions = prof.status === 'fulfilled' ? parseProfessions(prof.value) : previous[s]?.professions ?? [];
      out[s].avatar = (media.status === 'fulfilled' && parseAvatar(media.value)) || previous[s]?.avatar || null;
      console.log(`${c.name}: level ${out[s].level}`);
    } catch (e) {
      // Behåll senast kända värden om anropet misslyckas.
      out[s] = { ...(previous[s] ?? {}), status: 'error' };
      console.log(`${c.name}: fel (${e.message})`);
    }
  }

  await writeFile('data.json', JSON.stringify({ updated: new Date().toISOString(), characters: out }, null, 2) + '\n');
}

main().catch((e) => { console.error(e); process.exit(1); });

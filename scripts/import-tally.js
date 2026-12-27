#!/usr/bin/env node
/**
 * Import Tally.so CSV exports into data/tools.csv (and optionally data/partners.json).
 *
 * Usage:
 *   node scripts/import-tally.js <path-to-tally.csv> [--fast-track] [--featured] [--days 30]
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const csvInput = args.find(a => !a.startsWith('--'));
const isFastTrack = args.includes('--fast-track');
const isFeatured = args.includes('--featured');
const daysIdx = args.indexOf('--days');
const days = daysIdx !== -1 && args[daysIdx + 1] ? parseInt(args[daysIdx + 1], 10) || 30 : 30;

if (!csvInput) {
  console.error('Usage: node scripts/import-tally.js <path-to-tally.csv> [--fast-track] [--featured] [--days 30]');
  process.exit(1);
}

const rootDir = path.resolve(__dirname, '..');
const toolsCsvPath = path.join(rootDir, 'data', 'tools.csv');
const partnersJsonPath = path.join(rootDir, 'data', 'partners.json');

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some(c => c.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some(c => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

function csvCell(val) {
  const s = String(val || '').replace(/\r?\n/g, ' ').trim();
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function slugify(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function normalizeHost(rawUrl) {
  try {
    const u = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
    return u.hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

const existingRows = parseCSV(fs.readFileSync(toolsCsvPath, 'utf8'));
const existingSlugs = new Set();
const existingHosts = new Set();
for (const r of existingRows.slice(1)) {
  existingSlugs.add(slugify(r[0]));
  const h = normalizeHost(r[1]);
  if (h) existingHosts.add(h);
}

const tallyRows = parseCSV(fs.readFileSync(path.resolve(csvInput), 'utf8'));
if (tallyRows.length < 2) {
  console.log('No data rows found in Tally CSV.');
  process.exit(0);
}

const headers = tallyRows[0].map(h => h.toLowerCase());
const findCol = (...keywords) => headers.findIndex(h => keywords.some(k => h.includes(k)));

const colName = findCol('product name', 'name');
const colUrl = findCol('website url', 'url');
const colCat = findCol('category');
const colPricing = findCol('pricing');
const colDesc = findCol('description');
const colUsers = findCol('target', 'users');

if (colName === -1 || colUrl === -1 || colCat === -1 || colDesc === -1) {
  console.error('Could not match required columns in Tally CSV headers:', tallyRows[0]);
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10);
const expiresDate = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const partners = fs.existsSync(partnersJsonPath) ? JSON.parse(fs.readFileSync(partnersJsonPath, 'utf8')) : {};

const toAppend = [];
let skipped = 0;

for (const r of tallyRows.slice(1)) {
  const name = (r[colName] || '').trim();
  let url = (r[colUrl] || '').trim();
  if (!name || !url) {
    skipped++;
    continue;
  }
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;

  const slug = slugify(name);
  const host = normalizeHost(url);
  if (existingSlugs.has(slug) || (host && existingHosts.has(host))) {
    console.log(`Skipping duplicate: ${name} (${url})`);
    skipped++;
    continue;
  }

  const category = (r[colCat] || 'Automation').trim();
  const pricing = colPricing !== -1 && r[colPricing] ? r[colPricing].trim() : 'Paid';
  const desc = (r[colDesc] || '').trim();
  const users = colUsers !== -1 && r[colUsers] ? r[colUsers].trim() : 'Finance teams';
  const verifyStatus = (isFeatured || isFastTrack) ? `verified_${today}` : 'pending';

  toAppend.push([name, url, category, pricing, desc, users, verifyStatus].map(csvCell).join(','));
  existingSlugs.add(slug);
  if (host) existingHosts.add(host);

  if (isFeatured) {
    partners[slug] = {
      status: 'active',
      relationship: 'sponsored',
      destination_url: url,
      label: 'Sponsored',
      featured: true,
      expires_at: expiresDate,
      disclosure: 'Sponsored placement. Editorial inclusion remains independent.',
    };
  } else if (isFastTrack) {
    partners[slug] = {
      status: 'active',
      relationship: 'fast_track',
      destination_url: url,
      dofollow: true,
      featured: false,
    };
  }
}

if (toAppend.length > 0) {
  const current = fs.readFileSync(toolsCsvPath, 'utf8');
  const prefix = current.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(toolsCsvPath, current + prefix + toAppend.join('\n') + '\n');
  if (isFeatured || isFastTrack) {
    fs.writeFileSync(partnersJsonPath, JSON.stringify(partners, null, 2) + '\n');
  }
}

console.log(`Imported ${toAppend.length} tool(s), skipped ${skipped}.${isFeatured ? ` Featured expires_at=${expiresDate}.` : ''}`);
console.log('Next: run "npm run build && npm run check" to verify.');

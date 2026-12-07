/**
 * npm run whatsapp:templates              print every template's create payload (dry run, no network)
 * npm run whatsapp:templates -- --status  list the templates on the WhatsApp Business Account and their status
 * npm run whatsapp:templates -- --apply   create the ones that don't exist yet (existing ones are never touched)
 *
 * Needs WHATSAPP_ACCESS_TOKEN and WHATSAPP_BUSINESS_ACCOUNT_ID for --status / --apply.
 */
import { config } from '../config';
import { WHATSAPP_TEMPLATES, toMetaTemplate } from '../utils/whatsappTemplates';

const base = () => `https://graph.facebook.com/${config.whatsappApiVersion}/${config.whatsappBusinessAccountId}/message_templates`;

async function graph(method: 'GET' | 'POST', url: string, body?: unknown): Promise<any> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${config.whatsappToken}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

async function existing(): Promise<Array<{ name: string; status: string; category: string; language: string }>> {
  const all: any[] = [];
  let url: string | undefined = `${base()}?fields=name,status,category,language&limit=100`;
  while (url) {
    // eslint-disable-next-line no-await-in-loop
    const page = await graph('GET', url);
    all.push(...(page.data ?? []));
    url = page.paging?.next;
  }
  return all;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const templates = Object.values(WHATSAPP_TEMPLATES);

  if (!args.includes('--status') && !args.includes('--apply')) {
    console.log(JSON.stringify(templates.map(toMetaTemplate), null, 2));
    console.log(`\n${templates.length} templates (dry run). --status to check Meta, --apply to create the missing ones.`);
    return;
  }
  if (!config.whatsappToken || !config.whatsappBusinessAccountId) {
    throw new Error('WHATSAPP_ACCESS_TOKEN and WHATSAPP_BUSINESS_ACCOUNT_ID must be set');
  }

  const live = await existing();
  if (args.includes('--status')) {
    for (const t of templates) {
      const found = live.filter((l) => l.name === t.name);
      console.log(`${t.name.padEnd(34)} ${t.category.padEnd(14)} ${found.length ? found.map((f) => `${f.language}:${f.status}`).join(', ') : 'NOT SUBMITTED'}`);
    }
    return;
  }

  for (const t of templates) {
    if (live.some((l) => l.name === t.name)) {
      console.log(`skip    ${t.name} (already on Meta)`);
      continue;
    }
    // shortcut: document headers need a sample file handle from Meta's resumable upload API;
    // create those few in WhatsApp Manager (docs/whatsapp-templates.md) until this script uploads one.
    if ('header' in t && t.header === 'DOCUMENT') {
      console.log(`manual  ${t.name} (document header: create it in WhatsApp Manager)`);
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await graph('POST', base(), toMetaTemplate(t));
      console.log(`created ${t.name}: ${res.status ?? 'PENDING'}`);
    } catch (error) {
      console.log(`FAILED  ${t.name}: ${String(error)}`);
    }
  }
}

main().catch((error) => {
  console.error(String(error));
  process.exit(1);
});

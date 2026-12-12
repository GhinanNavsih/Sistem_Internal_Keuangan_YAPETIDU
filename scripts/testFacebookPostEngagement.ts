/**
 * One-off, read-only test of the Facebook Graph API for one Page post.
 * Sends a GET to /{post-id}/likes, /comments and /sharedposts and reports what
 * comes back. It writes nothing to Facebook.
 *
 * Usage:
 *   FB_PAGE_TOKEN=<page access token> npx tsx scripts/testFacebookPostEngagement.ts <post-id> [out.json]
 *
 * <post-id> is the Page post id, usually "<page-id>_<post-number>".
 * The token is read from the environment and never printed. The optional
 * out.json holds names and ids of real people: delete it after review.
 */
import { writeFileSync } from 'node:fs';

const GRAPH = 'https://graph.facebook.com/v26.0';
const MAX_PAGES = 50;
const SAMPLE_ROWS = 3;

const EDGES = [
  { edge: 'likes', fields: 'id,name', summary: true },
  { edge: 'comments', fields: 'id,message,created_time,from{id,name}', summary: true },
  { edge: 'sharedposts', fields: 'id,from{id,name},via{id,name},created_time', summary: false },
] as const;

type GraphError = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
};

type GraphPage = {
  data?: unknown[];
  paging?: { next?: string };
  summary?: { total_count?: number };
  error?: GraphError;
};

type EdgeResult = {
  rows: unknown[];
  totalCount: number | null;
  error?: string;
};

function describeError(status: number, error: GraphError | undefined): string {
  const detail = error?.message ?? 'no message';
  const type = error?.type ?? '?';
  const code = error?.code ?? '?';
  const subcode = error?.error_subcode ? `, subcode ${error.error_subcode}` : '';
  return `HTTP ${status}: ${detail} (type ${type}, code ${code}${subcode})`;
}

async function readEdge(url: string): Promise<EdgeResult> {
  const rows: unknown[] = [];
  let totalCount: number | null = null;
  let next: string | undefined = url;
  for (let page = 0; next && page < MAX_PAGES; page += 1) {
    const response = await fetch(next);
    const body = (await response.json()) as GraphPage;
    if (!response.ok || body.error) {
      return { rows, totalCount, error: describeError(response.status, body.error) };
    }
    if (page === 0) totalCount = body.summary?.total_count ?? null;
    rows.push(...(body.data ?? []));
    next = body.paging?.next;
  }
  return { rows, totalCount };
}

async function main() {
  const token = process.env.FB_PAGE_TOKEN;
  const postId = process.argv[2];
  const outPath = process.argv[3];
  if (!token || !postId) {
    console.error(
      'Usage: FB_PAGE_TOKEN=<token> npx tsx scripts/testFacebookPostEngagement.ts <post-id> [out.json]',
    );
    process.exit(1);
  }

  const report: Record<string, EdgeResult> = {};
  for (const { edge, fields, summary } of EDGES) {
    const params = new URLSearchParams({ fields, limit: '100', access_token: token });
    if (summary) params.set('summary', 'total_count');
    const url = `${GRAPH}/${encodeURIComponent(postId)}/${edge}?${params}`;
    const result = await readEdge(url);
    report[edge] = result;

    const totals = result.totalCount === null ? '' : ` (Facebook total_count: ${result.totalCount})`;
    console.log(`\n${edge}: ${result.rows.length} returned${totals}`);
    if (result.error) console.log(`  ERROR ${result.error}`);
    for (const row of result.rows.slice(0, SAMPLE_ROWS)) {
      console.log(`  ${JSON.stringify(row)}`);
    }
  }

  if (outPath) {
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(`\nWrote ${outPath}. It contains names of real people; delete it after review.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

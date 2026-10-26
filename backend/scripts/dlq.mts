// npm run dlq -w backend -- list | clear <before ISO> <archive.jsonl>
// The dead-letter queue (alert DeadLetterQueueNotEmpty; docs/runbooks/incident-response.md ›
// "Dead-letter queue"). Entries hold the job name, its queue and id, the error as the worker
// logged it and when it failed — scheduled jobs carry no request data.
//   list   counts by queue, job and error, with each group's time range
//   clear  appends every entry that failed before <before> to <archive.jsonl>, then removes it
// Scheduled jobs run again on their next tick, so nothing is re-run from here. Uses REDIS_URL.
// Exit code 0 = done, 2 = could not run.
import 'dotenv/config';
import { appendFileSync } from 'node:fs';
import { Queue } from 'bullmq';

const DEAD_LETTER = 'dead-letter'; // src/worker/jobs.ts (not imported: it loads the job handlers)
const [cmd, before = '', archive = ''] = process.argv.slice(2);
const url = process.env.REDIS_URL;
if (!url || (cmd !== 'list' && cmd !== 'clear') || (cmd === 'clear' && (!before || !archive))) {
  console.error('usage: dlq list | dlq clear <before ISO> <archive.jsonl>   (needs REDIS_URL)');
  process.exit(2);
}
const cutoff = new Date(before);
if (cmd === 'clear' && Number.isNaN(cutoff.getTime())) {
  console.error(`not a time: ${before}`);
  process.exit(2);
}

interface Entry {
  queue: string;
  jobId?: string;
  error: string;
  failedAt: string;
}

const dlq = new Queue(DEAD_LETTER, { connection: { url, maxRetriesPerRequest: null }, prefix: 'mv' });
try {
  const jobs = await dlq.getJobs(['waiting', 'delayed', 'prioritized']);
  if (cmd === 'list') {
    const groups = new Map<string, { n: number; first: string; last: string }>();
    for (const j of jobs) {
      const d = j.data as Entry;
      // Prisma's first line is the call site; its "Code: … Message: …" line says what failed.
      const lines = d.error.split('\n').filter((l) => l.trim());
      const reason = lines.find((l) => /Code: |Message: /.test(l)) ?? lines[0] ?? '';
      const key = `${d.queue} · ${j.name} · ${reason.trim()}`.slice(0, 200);
      const g = groups.get(key) ?? { n: 0, first: d.failedAt, last: d.failedAt };
      g.n += 1;
      if (d.failedAt < g.first) g.first = d.failedAt;
      if (d.failedAt > g.last) g.last = d.failedAt;
      groups.set(key, g);
    }
    console.log(`${jobs.length} entr${jobs.length === 1 ? 'y' : 'ies'} in ${DEAD_LETTER}`);
    for (const [key, g] of [...groups].sort((a, b) => a[1].first.localeCompare(b[1].first)))
      console.log(`${String(g.n).padStart(5)}  ${g.first} … ${g.last}  ${key}`);
  } else {
    let cleared = 0;
    for (const j of jobs) {
      const d = j.data as Entry;
      if (!(new Date(d.failedAt) < cutoff)) continue;
      // Archived first: an entry is never removed without its record.
      appendFileSync(archive, `${JSON.stringify({ name: j.name, ...d, clearedAt: new Date().toISOString() })}\n`);
      await j.remove();
      cleared += 1;
    }
    console.log(`cleared ${cleared} of ${jobs.length} (failed before ${cutoff.toISOString()}); archived to ${archive}`);
  }
} catch (err) {
  console.error(`dlq could not run: ${(err as Error).message}`);
  process.exitCode = 2;
} finally {
  await dlq.close();
}

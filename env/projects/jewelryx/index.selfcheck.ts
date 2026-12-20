// env/projects/jewelryx/index.selfcheck.ts — node env/projects/jewelryx/index.selfcheck.ts → exit 0 when green.
// Pure arms: JewelryX on Shay's machine: an old worktree's own mongo container (mongo.ts), portless names and
// wrapping, and what the kit's project folder does with them plugged in. Nothing is run.
import { devCommands } from '../../../projects/jewelryx/dev.ts';
import { seedUrl, stackUrls, teardown } from '../../../projects/jewelryx/index.ts';
import { plug } from '../../../src/seams.ts';
import { oldContainerSteps, pieces, portlessServers, stackNames } from './index.ts';

let failures = 0;
const check = (name: string, cond: unknown, detail = '') =>
  (console.log(cond ? `  ok   ${name}` : `  FAIL ${name}${detail ? ` — ${detail}` : ''}`) as unknown) || (cond || failures++);

// ── portless
check('names carry the full slug', stackNames('tools-workflow-v2').b2b === 'http://tools-workflow-v2.b2b.jewelryx.localhost');
check('B2B is the first app: it answers on the base port wf status probes', Object.keys(stackNames('s'))[0] === 'b2b');
const upper = stackNames('fix-TJEW-1-x');
check('a slug with capitals gives lowercase hosts that are their own URL origin', Object.values(upper).every((o) => o === o.toLowerCase() && new URL(o).origin === o), JSON.stringify(upper));
check('portless registers the lowercase name the dev server is given', portlessServers('fix-TJEW-1-x')!.wrap({ role: 'b2b', port: 1, command: 'c' }).command.includes('--name fix-tjew-1-x.b2b.jewelryx '));
const s = portlessServers('my-slug');
const named = devCommands('18001', { origins: s!.origins, wrap: s!.wrap });
check('each server runs behind its portless name', named[1].command === 'portless --name my-slug.b2b.jewelryx --app-port 18001 -- pnpm dev:frontend --port 18001 --strictPort' && named[2].env.PUBLIC_API_URL === 'http://my-slug.api.jewelryx.localhost/api/v1', named[1].command);
check('an auto-started proxy stays plain HTTP', named.every((c) => c.env.PORTLESS_HTTPS === '0'));
check('the backend writes its links on the direct b2b origin, the B2B_URL verification compares a mailed link with', named[0].env.B2B_PUBLIC_URL === 'http://localhost:18001/b2b' && named[0].env.CORS_ORIGINS === 'http://my-slug.b2b.jewelryx.localhost,http://my-slug.admin.jewelryx.localhost,http://localhost:18001,http://localhost:38001', JSON.stringify(named[0].env));
process.env.PORTLESS = '0';
check('PORTLESS=0 serves the ports directly', portlessServers('my-slug') === null);
delete process.env.PORTLESS;

// ── the kit's project folder, with these pieces plugged in
plug({ project: pieces });
check('a person gets the portless names', stackUrls({ slug: 'my-slug', port: 18001 }).b2b === 'http://my-slug.b2b.jewelryx.localhost');

// ── the worktrees' databases are the kit's: the MongoDB on 27017, container or native (native on this machine since 2026-10-08)
check('a worktree\'s database is in the kit\'s MongoDB, whatever its own port', seedUrl({ slug: 'fix-bjew-1', port: 17554 }) === 'mongodb://127.0.0.1:27017');
const down = teardown({ slug: 'fix-bjew-1', worktree: 'C:/wt/fix-bjew-1' });
check('reap closes this checkout\'s browsers, drops the worktree\'s database and stranded test databases, then its own container if it has one, then portless routes', down.map((x) => x.label).join(' → ') === "close this checkout's browsers → drop database → drop stranded test databases → its own mongo container, if any → portless prune", down.map((x) => x.label).join(' → '));
check('the plan itself runs nothing (the container is looked for at reap)', down.slice(0, 3).every((x) => typeof x.run === 'function'));
// A worktree made before 2026-10-04: its own container, volume and compose network.
const old = oldContainerSteps('fix-bjew-1', true);
check('made before: container (with its anonymous volumes, -v), volume, compose network', old.map((x) => x.label).join(' → ') === 'docker rm mongo → docker volume rm → docker network rm' && old[0].args!.includes('-v'), old.map((x) => x.label).join(' → '));
check('docker names come from the slug', old[0].args!.at(-1) === 'jewelryx-mongo-fix-bjew-1' && old[1].args!.at(-1) === 'jewelryx-wt-mongo-fix-bjew-1' && old[2].args!.join(' ') === 'network rm jewelryx-wt-fix-bjew-1_default');
check('none: nothing to remove', oldContainerSteps('fix-bjew-1', false).length === 0);
// By label, not position: a step added ahead of it (the browser close, #180) must not read as a
// failure of this one.
const prune = down.find((x) => x.label === 'portless prune') as { env: Record<string, string>; args: string[] } | undefined;
check('portless prune runs with CI=1', prune?.env.CI === '1' && prune?.args.join(' ') === 'prune', JSON.stringify(prune));

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall arms green');
process.exit(failures ? 1 : 0);

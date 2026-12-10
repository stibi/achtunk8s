// The server's command line for sign-in (ADR 0028), run where the server runs, with its
// environment, e.g. `kubectl exec deploy/achtung -- node src/admin.ts invite`:
//
//   invite         a one-time code for a new person, valid 24 hours
//   list           everybody, their signed-in devices, and pending invites
//   revoke <id>    signs a device out (its id from `list`)
//
// Whoever can run this can already read the server's database, so it needs no sign-in.
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/client.ts";
import { identityFor } from "./services/identity.ts";

const usage = "Usage: node src/admin.ts invite | list | revoke <device id>\n";

type Admin = ReturnType<typeof identityFor>["admin"];

const print = (text: string) => process.stdout.write(`${text}\n`);
const when = (date: Date) => date.toISOString().replace(/\.\d+Z$/, "Z");

async function invite(admin: Admin): Promise<number> {
  const { code, expiresAt } = await admin.invite();
  print(code);
  print(`Valid once, until ${when(expiresAt)}. Enter it on the sign-in screen.`);
  return 0;
}

async function list(admin: Admin): Promise<number> {
  const { people, invites } = await admin.list();
  for (const person of people) {
    print(`${person.id}  ${person.name}  (since ${when(person.createdAt)})`);
    for (const device of person.devices) {
      print(
        `    device ${device.id}  ${device.name}  signed in ${when(device.createdAt)}, last used ${when(device.lastUsedAt)}`,
      );
    }
  }
  for (const pending of invites) {
    const forWhom = pending.actorId === null ? "a new person" : `a device of ${pending.actorId}`;
    const by = pending.createdBy === null ? "this CLI" : `device ${pending.createdBy}`;
    print(`invite ${pending.id}  for ${forWhom}, made by ${by}, until ${when(pending.expiresAt)}`);
  }
  return 0;
}

async function revoke(admin: Admin, argument: string | undefined): Promise<number> {
  const id = Number(argument);
  if (!Number.isInteger(id) || id <= 0) {
    process.stderr.write(usage);
    return 2;
  }
  if (!(await admin.revokeDevice(id))) {
    process.stderr.write(`No signed-in device ${id}\n`);
    return 1;
  }
  print(`Device ${id} is signed out.`);
  return 0;
}

const commands: Record<string, (admin: Admin, argument: string | undefined) => Promise<number>> = {
  invite,
  list,
  revoke,
};

const [name = "", argument] = process.argv.slice(2);
const command = commands[name];
if (command === undefined) {
  process.stderr.write(usage);
  process.exitCode = 2;
} else {
  const { pool, db } = openDatabase(loadConfig().databaseUrl);
  try {
    process.exitCode = await command(identityFor(db).admin, argument);
  } finally {
    await pool.end();
  }
}

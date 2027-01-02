/* eslint-disable no-console -- command-line script: prints the seeded logins */
/**
 * Repeatable local setup: safe to run many times (upserts / create-if-missing).
 * - supported parameters
 * - one user per role (credentials from environment variables, never hard-coded)
 * - example threshold rules
 * - demo devices; a device key is printed ONCE when the device is first created
 */
import { AlertSeverity, ComparisonOperator, PrismaClient, Role } from '@prisma/client';
import { generateDeviceKey, hashPassword } from '../common/utils/crypto';
import { PARAMETERS } from '../telemetry/parameter-catalog';

const prisma = new PrismaClient();

async function seedUsers(): Promise<void> {
  const users: { role: Role; email?: string; password?: string }[] = [
    { role: Role.ADMIN, email: process.env.SEED_ADMIN_EMAIL, password: process.env.SEED_ADMIN_PASSWORD },
    { role: Role.OPERATOR, email: process.env.SEED_OPERATOR_EMAIL, password: process.env.SEED_OPERATOR_PASSWORD },
    { role: Role.VIEWER, email: process.env.SEED_VIEWER_EMAIL, password: process.env.SEED_VIEWER_PASSWORD },
  ];
  for (const u of users) {
    if (!u.email || !u.password) {
      console.log(`seed: skipping ${u.role} user (SEED_${u.role}_EMAIL / _PASSWORD not set)`);
      continue;
    }
    if (u.password.length < 12) throw new Error(`SEED_${u.role}_PASSWORD must be at least 12 characters`);
    const email = u.email.trim().toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      console.log(`seed: user ${email} exists (password unchanged)`);
      continue;
    }
    await prisma.user.create({ data: { email, role: u.role, passwordHash: await hashPassword(u.password) } });
    console.log(`seed: created ${u.role} user ${email}`);
  }
}

async function seedParameters(): Promise<void> {
  for (const p of PARAMETERS) {
    await prisma.parameter.upsert({ where: { name: p.name }, create: p, update: p });
  }
  console.log(`seed: ${PARAMETERS.length} parameters`);
}

async function seedRules(): Promise<void> {
  const rules = [
    { name: 'pH too low', parameter: 'ph', operator: ComparisonOperator.LT, threshold: 6.5, severity: AlertSeverity.WARNING },
    { name: 'pH too high', parameter: 'ph', operator: ComparisonOperator.GT, threshold: 8.5, severity: AlertSeverity.WARNING },
    { name: 'Water temperature high', parameter: 'temperature', operator: ComparisonOperator.GT, threshold: 35, severity: AlertSeverity.CRITICAL },
    { name: 'Low dissolved oxygen', parameter: 'dissolved_oxygen', operator: ComparisonOperator.LT, threshold: 4, severity: AlertSeverity.CRITICAL },
    // INFO: a heads-up, not an emergency (normal turbidity stays below 8 NTU)
    { name: 'Turbidity high', parameter: 'turbidity', operator: ComparisonOperator.GT, threshold: 10, severity: AlertSeverity.INFO },
  ];
  for (const r of rules) {
    const existing = await prisma.alertRule.findFirst({ where: { name: r.name, deviceId: null } });
    if (!existing) await prisma.alertRule.create({ data: r });
  }
  console.log(`seed: ${rules.length} global alert rules`);
}

async function seedDevices(): Promise<void> {
  if (process.env.SEED_DEMO_DEVICES === 'false') {
    console.log('seed: demo devices skipped (SEED_DEMO_DEVICES=false)');
    return;
  }
  const pepper = process.env.DEVICE_KEY_PEPPER;
  if (!pepper) throw new Error('DEVICE_KEY_PEPPER is required to create device keys');
  const devices = [
    {
      deviceUid: 'POD-LOOP-001',
      name: 'Treatment loop 1',
      site: 'Lagos Plant A',
      location: 'Line 1 outlet',
      metadata: { model: 'PX-200', firmware: '1.4.2' },
    },
    {
      deviceUid: 'POD-LOOP-002',
      name: 'Treatment loop 2',
      site: 'Lagos Plant A',
      location: 'Line 2 outlet',
      metadata: { model: 'PX-200', firmware: '1.4.2' },
    },
    {
      deviceUid: 'POD-TANK-003',
      name: 'Storage tank 3',
      site: 'Abeokuta Depot',
      location: 'Tank 3',
      metadata: { model: 'TX-50', firmware: '2.0.1' },
    },
  ];
  for (const d of devices) {
    const existing = await prisma.device.findUnique({ where: { deviceUid: d.deviceUid } });
    if (existing) continue;
    const key = generateDeviceKey(pepper);
    await prisma.$transaction(async (tx) => {
      const device = await tx.device.create({ data: d });
      await tx.deviceKey.create({ data: { deviceId: device.id, prefix: key.prefix, keyHash: key.hash } });
    });
    console.log(`seed: created device ${d.deviceUid}  key (shown once): ${key.plaintext}`);
  }
}

async function main(): Promise<void> {
  await seedParameters();
  await seedUsers();
  await seedRules();
  await seedDevices();
}

main()
  .catch((err) => {
    console.error('seed failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

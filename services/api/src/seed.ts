import { PrismaClient } from '@prisma/client';
import { hashAdmitCode, hashPasswordScrypt, generateTotpSecret } from './auth.js';

/**
 * Seeds realistic non-secret metadata (centres, candidate seats, staff/wallet accounts)
 * with zero exam keys, zero shares, and zero exam plaintext.
 */
export async function seedDatabase(
  prisma: PrismaClient,
  options: {
    examId?: string;
    boardAddress: string;
    custodianAddresses: string[];
    centreAddresses: string[];
    auditorUsername?: string;
    auditorPassword?: string;
    auditorTotpSecret?: string;
    printOpUsername?: string;
    printOpPassword?: string;
    printOpTotpSecret?: string;
  },
): Promise<{
  auditorTotpSecret: string;
  printOpTotpSecret: string;
  seededSeats: Array<{ examId: string; centreIndex: number; seatId: string; admitCode: string }>;
}> {
  const examId = options.examId ?? '202601';

  await prisma.userAccount.upsert({
    where: { walletAddress: options.boardAddress.toLowerCase() },
    update: { role: 'board_admin', active: true },
    create: {
      walletAddress: options.boardAddress.toLowerCase(),
      role: 'board_admin',
      active: true,
    },
  });

  for (let i = 0; i < options.custodianAddresses.length; i++) {
    const addr = options.custodianAddresses[i]!.toLowerCase();
    await prisma.userAccount.upsert({
      where: { walletAddress: addr },
      update: { role: 'custodian', active: true },
      create: { walletAddress: addr, role: 'custodian', active: true },
    });
  }

  const centreCities = [
    { code: 'CTR-NORTH-01', name: 'North Zone Assessment Hub', city: 'New Delhi' },
    { code: 'CTR-WEST-02', name: 'West Zone Technical Centre', city: 'Pune' },
    { code: 'CTR-SOUTH-03', name: 'South Zone Exam Complex', city: 'Bengaluru' },
  ];

  for (let i = 0; i < options.centreAddresses.length; i++) {
    const addr = options.centreAddresses[i]!.toLowerCase();
    const meta = centreCities[i] ?? {
      code: `CTR-${i + 1}`,
      name: `Centre ${i + 1}`,
      city: 'Metro',
    };
    await prisma.userAccount.upsert({
      where: { walletAddress: addr },
      update: { role: 'centre_admin', active: true },
      create: { walletAddress: addr, role: 'centre_admin', active: true },
    });
    await prisma.centreRecord.upsert({
      where: { centreIndex: i },
      update: {
        code: meta.code,
        name: meta.name,
        city: meta.city,
        accountAddress: addr,
      },
      create: {
        centreIndex: i,
        code: meta.code,
        name: meta.name,
        city: meta.city,
        accountAddress: addr,
        x25519PublicKey: '0x' + '00'.repeat(32),
      },
    });
  }

  const auditorSecret =
    options.auditorTotpSecret ?? process.env.AUDITOR_TOTP_SECRET ?? generateTotpSecret();
  const printSecret =
    options.printOpTotpSecret ?? process.env.PRINT_OP_TOTP_SECRET ?? generateTotpSecret();

  await prisma.userAccount.upsert({
    where: { username: options.auditorUsername ?? 'auditor.lead' },
    update: {
      role: 'auditor',
      passwordHash: hashPasswordScrypt(options.auditorPassword ?? 'AuditStaff#2026!'),
      totpSecret: auditorSecret,
      active: true,
    },
    create: {
      username: options.auditorUsername ?? 'auditor.lead',
      role: 'auditor',
      passwordHash: hashPasswordScrypt(options.auditorPassword ?? 'AuditStaff#2026!'),
      totpSecret: auditorSecret,
      active: true,
    },
  });

  await prisma.userAccount.upsert({
    where: { username: options.printOpUsername ?? 'print.ops' },
    update: {
      role: 'print_operator',
      passwordHash: hashPasswordScrypt(options.printOpPassword ?? 'PrintOps#2026!'),
      totpSecret: printSecret,
      active: true,
    },
    create: {
      username: options.printOpUsername ?? 'print.ops',
      role: 'print_operator',
      passwordHash: hashPasswordScrypt(options.printOpPassword ?? 'PrintOps#2026!'),
      totpSecret: printSecret,
      active: true,
    },
  });

  const candidateNames = [
    'Aarav Sharma',
    'Bhavna Iyer',
    'Chirag Verma',
    'Diya Nair',
    'Eshan Kulkarni',
    'Farah Khan',
    'Gaurav Mehta',
    'Hema Krishnan',
    'Ishaan Patel',
    'Jaya Deshmukh',
    'Karan Malhotra',
    'Leela Menon',
  ];

  const seededSeats: Array<{
    examId: string;
    centreIndex: number;
    seatId: string;
    admitCode: string;
  }> = [];
  for (let i = 0; i < 12; i++) {
    const centreIndex = i % Math.max(1, options.centreAddresses.length);
    const seatId = `SEAT-${String(i + 1).padStart(3, '0')}`;
    const admitCode = `ADM-${examId}-${String(1001 + i)}`;
    const email = `candidate.${String(i + 1).padStart(3, '0')}@paperguard.edu`;
    await prisma.candidateSeat.upsert({
      where: { examId_seatId: { examId, seatId } },
      update: {
        centreIndex,
        admitCodeHash: hashAdmitCode(admitCode),
        candidateName: candidateNames[i]!,
        email,
        allocated: true,
        conflictReason: null,
      },
      create: {
        examId,
        centreIndex,
        seatId,
        admitCodeHash: hashAdmitCode(admitCode),
        candidateName: candidateNames[i]!,
        email,
        allocated: true,
      },
    });
    seededSeats.push({ examId, centreIndex, seatId, admitCode });
  }

  return { auditorTotpSecret: auditorSecret, printOpTotpSecret: printSecret, seededSeats };
}

const isDirectRun =
  typeof process !== 'undefined' && process.argv[1] && process.argv[1].endsWith('seed.js');

if (isDirectRun) {
  const prisma = new PrismaClient();
  const boardAddress = process.env.BOARD_ADDRESS ?? '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
  const custodianAddresses = (
    process.env.CUSTODIAN_ADDRESSES ??
    '0x90F79bf6EB2c4f870365E785982E1f101E93b906,0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65,0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc,0x976EA74026E726554dB657fA54763abd0C3a0aa9,0x14dC79964da2C08b23698B3D3cc7Ca32193d9955'
  ).split(',');
  const centreAddresses = (
    process.env.CENTRE_ADDRESSES ??
    '0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f,0xa0Ee7A142d267C1f36714E4a8F75612F20a79720,0xBcd4042DE499D14e55001CcbB24a551F3b954096'
  ).split(',');

  seedDatabase(prisma, {
    boardAddress,
    custodianAddresses,
    centreAddresses,
  })
    .then((res) => {
      console.log(
        `[seed] Seeded 3 centres, 5 custodians, 2 staff (TOTP), and ${res.seededSeats.length} candidate seats (no secrets).`,
      );
      return prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error(err);
      await prisma.$disconnect();
      process.exit(1);
    });
}

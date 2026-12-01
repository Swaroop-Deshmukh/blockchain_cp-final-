import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'hardhat';

async function main() {
  const [deployer, treasury, auditor] = await ethers.getSigners();
  if (!deployer || !treasury || !auditor) {
    throw new Error('Missing Hardhat signers');
  }

  const minStake = ethers.parseEther('1');
  const slashPenalty = ethers.parseEther('0.5');

  const Custody = await ethers.getContractFactory('CustodyRegistry');
  const custody = await Custody.deploy(deployer.address, minStake, treasury.address);
  await custody.waitForDeployment();

  const ExamRegistry = await ethers.getContractFactory('ExamRegistry');
  const registry = await ExamRegistry.deploy(deployer.address, await custody.getAddress());
  await registry.waitForDeployment();

  const ExamRelease = await ethers.getContractFactory('ExamRelease');
  const release = await ExamRelease.deploy(
    deployer.address,
    await registry.getAddress(),
    await custody.getAddress(),
    slashPenalty,
  );
  await release.waitForDeployment();

  const AuditLog = await ethers.getContractFactory('AuditLog');
  const auditLog = await AuditLog.deploy(deployer.address);
  await auditLog.waitForDeployment();

  const MerkleVerifier = await ethers.getContractFactory('MerkleVerifier');
  const merkleVerifier = await MerkleVerifier.deploy();
  await merkleVerifier.waitForDeployment();

  await (
    await custody.grantRole(await custody.EXAM_LOCK_ROLE(), await registry.getAddress())
  ).wait();
  await (await custody.grantRole(await custody.SLASHING_ROLE(), await release.getAddress())).wait();
  await (
    await registry.grantRole(await registry.LIFECYCLE_ROLE(), await release.getAddress())
  ).wait();
  await (await registry.grantRole(await registry.AUDITOR_ROLE(), auditor.address)).wait();

  const network = await ethers.provider.getNetwork();
  const out = {
    chainId: Number(network.chainId),
    custodyRegistry: await custody.getAddress(),
    examRegistry: await registry.getAddress(),
    examRelease: await release.getAddress(),
    auditLog: await auditLog.getAddress(),
    merkleVerifier: await merkleVerifier.getAddress(),
    deployedAt: new Date().toISOString(),
  };

  const outDir = path.resolve(__dirname, '../deployments');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'local.json');
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

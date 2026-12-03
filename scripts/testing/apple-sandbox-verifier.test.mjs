import { generateKeyPairSync, randomUUID, sign, X509Certificate } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { SignedDataVerifier } from "@apple/app-store-server-library";
import { appleSandboxVerifier } from "../../apps/ai-pilot/apple-sandbox-verifier.mjs";

const {KJUR} = createRequire(import.meta.resolve("@apple/app-store-server-library"))("jsrsasign");
const config = {enabled:true,productId:"fixture.credit",appAppleId:1234};
const expected = {transactionId:"1234567890123456789",appAccountToken:randomUUID()};
const now = Date.now();
const purchase = {...expected,originalTransactionId:expected.transactionId,productId:config.productId,
  environment:"Sandbox",bundleId:"ai.startupbot.ios",type:"Consumable",quantity:1,
  transactionReason:"PURCHASE",inAppOwnershipType:"PURCHASED",purchaseDate:now-3000,signedDate:now};
const refund = {...purchase,revocationDate:now-1000,revocationType:"REFUND_FULL",revocationPercentage:100000};
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function certificate(name,parent,extension,ca) {
  const keys = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const subject = {str:"/CN=Local fixture "+name};
  const ext = [{extname:"basicConstraints",cA:ca}];
  if (extension) ext.push({extname:extension,extn:"0500"});
  const pem = KJUR.asn1.x509.X509Util.newCertPEM({
    serial:{int:name.length},sigalg:"SHA256withECDSA",issuer:parent?.subject ?? subject,subject,
    notbefore:{str:"200101000000Z"},notafter:{str:"490101000000Z"},ext,
    sbjpubkey:keys.publicKey.export({format:"pem",type:"spki"}),
    cakey:(parent?.key ?? keys.privateKey).export({format:"pem",type:"pkcs8"}),
  });
  return {subject,key:keys.privateKey,cert:new X509Certificate(pem)};
}

const root = certificate("root",null,null,true);
const intermediate = certificate("intermediate",root,"1.2.840.113635.100.6.2.1",true);
const leaf = certificate("leaf",intermediate,"1.2.840.113635.100.6.11.1",false);
function signed(payload,key=leaf.key) {
  const x5c = [leaf,intermediate,root].map(item => item.cert.raw.toString("base64"));
  const input = encode({alg:"ES256",x5c})+"."+encode(payload);
  return input+"."+sign("sha256",Buffer.from(input),{key,dsaEncoding:"ieee-p1363"}).toString("base64url");
}
function notification(inner,overrides={}) {
  return {version:"2.0",notificationUUID:randomUUID(),notificationType:"ONE_TIME_CHARGE",signedDate:now,
    data:{appAppleId:config.appAppleId,bundleId:purchase.bundleId,environment:"Sandbox",signedTransactionInfo:inner},
    ...overrides};
}

function localVerifier() {
  const prototype = SignedDataVerifier.prototype;
  const verify = prototype.verifyCertificateChain;
  vi.spyOn(prototype,"verifyCertificateChain").mockImplementation(function(roots,...args) {
    expect(roots).toHaveLength(1);
    expect(roots[0].subject).toContain("Apple Root CA - G3");
    return verify.call(this,[root.cert],...args);
  });
  vi.spyOn(prototype,"checkOCSPStatus").mockResolvedValue(undefined);
  return appleSandboxVerifier(config);
}
afterEach(() => vi.restoreAllMocks());

it("requires explicit sandbox configuration", () => {
  for (const options of [undefined,null,{}, {...config,environment:"Production"},{...config,enableOnlineChecks:false},
    {...config,rootCertificates:[root.cert.raw]},{...config,enabled:false},{...config,appAppleId:0},{...config,productId:" "}])
    expect(() => appleSandboxVerifier(options)).toThrow("apple_sandbox_not_configured");
});

it("rejects the local chain with the unmodified Apple verifier", async () => {
  const v = appleSandboxVerifier(config);
  await expect(v.verifyTransaction(signed(purchase),expected)).rejects.toThrow("apple_sandbox_unverified");
  await expect(v.verifyNotification(signed(notification(signed(purchase))))).rejects.toThrow("apple_sandbox_unverified");
});

it("checks the local chain, signature and transaction identity and returns only signed facts", async () => {
  const v = localVerifier();
  const result = await v.verifyTransaction(signed({...purchase,appAccountToken:expected.appAccountToken.toUpperCase()}),expected);
  expect(result).toEqual({...expected,bundleId:purchase.bundleId,environment:"Sandbox",productId:config.productId,
    purchaseDate:purchase.purchaseDate,signedDate:now,revocationDate:null});
  expect(Object.isFrozen(result)).toBe(true);
  expect(SignedDataVerifier.prototype.checkOCSPStatus).toHaveBeenCalledTimes(2);
  await expect(v.verifyTransaction(signed(purchase,root.key),expected)).rejects.toThrow("apple_sandbox_unverified");
  await expect(v.verifyTransaction(signed(purchase),{...expected,transactionId:"1"})).rejects.toThrow("apple_sandbox_unverified");
  await expect(v.verifyTransaction(signed(purchase),{...expected,appAccountToken:randomUUID()})).rejects.toThrow("apple_sandbox_unverified");
});

it("fails closed without exposing certificate status errors or signed inputs", async () => {
  const v = localVerifier();
  SignedDataVerifier.prototype.checkOCSPStatus.mockRejectedValue(new Error("fixture detail"));
  const error = await v.verifyTransaction(signed(purchase),expected).catch(e => e);
  expect(error.message).toBe("apple_sandbox_unverified");
  expect(error.cause).toBeUndefined();
});

it("rejects unsupported signed purchases and malformed envelopes", async () => {
  const v = localVerifier();
  for (const change of [
    {bundleId:"other.app"},{environment:"Production"},{environment:"Xcode"},{environment:"LocalTesting"},
    {productId:"other"},{transactionId:123},{originalTransactionId:"2"},{appAccountToken:undefined},
    {appAccountToken:"invalid"},{quantity:2},{type:"Auto-Renewable Subscription"},{transactionReason:"RENEWAL"},
    {inAppOwnershipType:"FAMILY_SHARED"},{expiresDate:now-1},{expiresDate:now+1000},
    {exp:1},{purchaseDate:now+1},{signedDate:undefined},{signedDate:now+86400000},
    {revocationReason:1},{revocationDate:now-1},{revocationType:"REFUND_FULL"},
    {...refund,revocationType:"REFUND_PRORATED"},{...refund,revocationPercentage:50000},
  ]) await expect(v.verifyTransaction(signed({...purchase,...change}),expected)).rejects.toThrow("apple_sandbox_unverified");
  for (const input of [null,{}, "x".repeat(131073),"invalid",signed(purchase)+"="])
    await expect(v.verifyTransaction(input,expected)).rejects.toThrow("apple_sandbox_unverified");
});

it("verifies both notification signatures and keeps full refunds distinguishable from purchases", async () => {
  const v = localVerifier();
  const charge = notification(signed(purchase));
  expect(await v.verifyNotification(signed(charge))).toMatchObject({
    ...expected,notificationType:"ONE_TIME_CHARGE",notificationUUID:charge.notificationUUID,revocationDate:null,
  });
  const reversal = notification(signed(refund),{notificationType:"REFUND"});
  expect(await v.verifyNotification(signed(reversal))).toMatchObject({
    ...expected,notificationType:"REFUND",notificationUUID:reversal.notificationUUID,revocationDate:refund.revocationDate,
  });
  expect((await v.verifyTransaction(signed(refund),expected)).revocationDate).toBe(refund.revocationDate);
  await expect(v.verifyNotification(signed(charge,root.key))).rejects.toThrow("apple_sandbox_unverified");
  const invalid = [
    notification(signed(purchase,root.key)),notification(signed({...purchase,environment:"Production"})),
    notification(signed({...purchase,bundleId:"other.app"})),notification(signed({...purchase,appAccountToken:undefined})),
    notification(signed(refund)),
    {...charge,notificationType:"REFUND"},{...charge,notificationType:"REFUND_REVERSED"},
    {...charge,notificationType:"TEST"},{...charge,version:"1.0"},{...charge,notificationUUID:"invalid"},
    {...charge,signedDate:now-1},{...charge,data:{...charge.data,appAppleId:42}},
    {...charge,data:{...charge.data,environment:"Production"}},{...charge,data:{...charge.data,bundleId:"other.app"}},
    {...charge,data:{...charge.data,signedTransactionInfo:undefined}},
  ];
  for (const item of invalid) await expect(v.verifyNotification(signed(item))).rejects.toThrow("apple_sandbox_unverified");
});

it("accepts a signed full refund without a percentage and preserves historical facts across replay", async () => {
  const v = localVerifier();
  const full = {...refund};
  delete full.revocationPercentage;
  const transaction = signed(full);
  expect(await v.verifyTransaction(transaction,expected)).toMatchObject({...expected,revocationDate:full.revocationDate});
  const charge = notification(signed({...purchase,signedDate:purchase.purchaseDate}),{signedDate:purchase.purchaseDate});
  const reversal = notification(transaction,{notificationType:"REFUND",notificationUUID:randomUUID()});
  const deliveries = [signed(reversal),signed(charge)];
  for (const index of [0,1,1,0]) {
    const event = index === 0 ? reversal : charge;
    expect(await v.verifyNotification(deliveries[index])).toMatchObject({
      ...expected,notificationUUID:event.notificationUUID,notificationType:event.notificationType,
      revocationDate:index === 0 ? full.revocationDate : null,
    });
  }
});

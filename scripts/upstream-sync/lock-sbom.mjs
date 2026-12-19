#!/usr/bin/env node
// Inventory package archives resolved by pnpm, including optional and development
// dependencies. Bundles carry separate input-based notices for shipped code.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

const [lockPath, licensePath, output] = process.argv.slice(2);
if (!output) throw new Error("Usage: node lock-sbom.mjs pnpm-lock.yaml pnpm-licenses.json output.cdx.json");
const bytes = readFileSync(lockPath);
const lock = parse(bytes.toString());
const licenses = new Map();
for (const entry of Object.values(JSON.parse(readFileSync(licensePath))).flat()) {
  for (const version of entry.versions) {
    let declared = entry.license;
    if (declared === "Unknown" && entry.name === "khroma" && version === "2.1.0") {
      const file = entry.paths.map((dir) => dir + "/license").find(existsSync);
      if (file && readFileSync(file, "utf8").startsWith("The MIT License (MIT)")) declared = "MIT";
    }
    if (declared && declared !== "Unknown") licenses.set(entry.name + "@" + version, declared);
  }
}
const components = [], edges = new Map();
function identity(id) {
  // Peer context selects a dependency instance, all instances use the same archive.
  return id.split("(")[0];
}
for (const id of Object.keys(lock.packages).sort()) {
  const i = id.lastIndexOf("@"), name = id.slice(0, i), version = lock.packages[id].version ?? id.slice(i + 1);
  if (i <= 0 || !version) throw new Error("Unexpected package id " + id);
  const integrity = lock.packages[id].resolution.integrity;
  const match = integrity?.match(/^(sha1|sha256|sha384|sha512)-([A-Za-z0-9+/=]+)$/);
  const component = { type: "library", "bom-ref": id, name, version, purl: `pkg:npm/${name.replace("@", "%40")}@${version}` };
  if (match) component.hashes = [{ alg: match[1].toUpperCase().replace("SHA", "SHA-"), content: Buffer.from(match[2], "base64").toString("hex") }];
  const tarball = lock.packages[id].resolution.tarball;
  if (tarball) component.externalReferences = [{ type: "distribution", url: tarball }];
  const license = licenses.get(name + "@" + version);
  if (license) component.licenses = [{ license: { name: license } }];
  components.push(component);
  edges.set(id, new Set());
}
function addDependencies(parent, dependencies) {
  for (const [name, resolution] of Object.entries(dependencies ?? {})) {
    const value = identity(typeof resolution === "string" ? resolution : resolution.version);
    const child = edges.has(name + "@" + value) ? name + "@" + value : value;
    if (!edges.has(child)) throw new Error(`Unresolved dependency in SBOM: ${parent} -> ${name} ${value}`);
    edges.get(parent).add(child);
  }
}
for (const [id, snapshot] of Object.entries(lock.snapshots)) {
  const parent = identity(id);
  for (const key of ["dependencies", "optionalDependencies"]) addDependencies(parent, snapshot[key]);
}
for (const [name, importer] of Object.entries(lock.importers)) {
  const parent = "workspace:" + name;
  components.push({ type: "application", name: name === "." ? "StartupBot" : name, "bom-ref": parent });
  edges.set(parent, new Set());
  for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) addDependencies(parent, importer[key]);
}
const hash = createHash("sha256").update(bytes).digest("hex");
const bom = {
  bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
  metadata: { properties: [
    { name: "startupbot:scope", value: "All lockfile archives for all platforms, including dev and optional dependencies. Edges combine peer contexts for identical archive bytes." },
    { name: "startupbot:pnpm-lock-sha256", value: hash },
  ] }, components,
  dependencies: [...edges].map(([ref, children]) => ({ ref, dependsOn: [...children].sort() })),
};
writeFileSync(output, JSON.stringify(bom) + "\n");

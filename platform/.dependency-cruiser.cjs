// Enforces ARCHITECTURE.md section 2. Layers: db < shared < domains < apps.
const SHARED = "auth|org|payments|messaging";
module.exports = {
  forbidden: [
    { name: "domains-never-import-each-other", severity: "error",
      from: { path: "^packages/masjid-domain" }, to: { path: "^packages/school-domain" } },
    { name: "domains-never-import-each-other-2", severity: "error",
      from: { path: "^packages/school-domain" }, to: { path: "^packages/masjid-domain" } },
    { name: "shared-has-no-product-logic", severity: "error",
      from: { path: `^packages/(${SHARED})` }, to: { path: "^(packages/(masjid|school)-domain|apps)" } },
    { name: "db-depends-on-nothing", severity: "error",
      from: { path: "^packages/db" }, to: { path: "^(packages/(?!db)|apps)" } },
    { name: "packages-never-import-apps", severity: "error",
      from: { path: "^packages" }, to: { path: "^apps" } },
    { name: "no-deep-imports", severity: "error",
      from: { path: "^(packages|apps)/([^/]+)/" },
      to: { path: "^packages/([^/]+)/src/(?!index\\.ts$)", pathNot: "^packages/$2/" } },
    // The browser bundle must never pull in server code (pg, crypto, secrets). Tests may, to prove the contract.
    { name: "web-bundle-never-imports-server-code", severity: "error",
      from: { path: "^apps/masjid-web/src" }, to: { path: "^(packages|apps/api)" } },
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
  ],
  options: { tsConfig: { fileName: "tsconfig.base.json" }, doNotFollow: { path: "node_modules" } },
};

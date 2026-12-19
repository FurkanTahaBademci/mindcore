import { test } from "node:test";
import assert from "node:assert/strict";
import { detectProject, matchProject, normalizeRemote, refKeys, slugify, type ProjectRef } from "./project.ts";

const P: ProjectRef[] = [
  { id: "11111111-1111-4111-8111-111111111111", name: "MINDCORE", slug: "mindcore", repoUrl: "https://github.com/acme/mindcore" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Web Site", slug: "web-site", repoUrl: null },
  { id: "33333333-3333-4333-8333-333333333333", name: "Api", slug: "api", repoUrl: "git@github.com:acme/backend.git" },
];

const found = (m: ReturnType<typeof matchProject>) => (m.kind === "found" ? m.project.slug : m.kind);

test("refKeys / normalizeRemote / slugify", () => {
  assert.deepEqual(refKeys("git@github.com:Acme/Repo.git"), { full: "git@github.com:acme/repo", ownerRepo: "acme/repo", last: "repo" });
  assert.equal(normalizeRemote("https://user:tok@github.com/acme/x.git"), "github.com/acme/x.git");
  assert.equal(normalizeRemote("git@github.com:acme/x.git"), "github.com:acme/x.git");
  assert.equal(slugify("My Repo_v2"), "my-repo-v2");
  assert.equal(slugify("--Web  Site--"), "web-site");
});

test("--project: id, slug, ad, remote, son parça", () => {
  assert.equal(found(matchProject(P, "22222222-2222-4222-8222-222222222222")), "web-site");
  assert.equal(found(matchProject(P, "MindCore")), "mindcore");
  assert.equal(found(matchProject(P, "Web Site")), "web-site");
  assert.equal(found(matchProject(P, "github.com/acme/backend")), "api");
  assert.equal(found(matchProject(P, "https://gitlab.com/someone/api")), "api");
  assert.equal(found(matchProject(P, "yok")), "none");
});

test("--project: birden fazla eşleşme tahmin edilmez", () => {
  const dup = [...P, { id: "4", name: "mindcore", slug: "mindcore-2", repoUrl: null }];
  assert.equal(found(matchProject(dup, "mindcore")), "ambiguous");
});

test("depodan bulma: önce origin ↔ repoUrl, sonra klasör adı", () => {
  assert.equal(found(detectProject(P, { folderName: "whatever", remoteUrl: "git@github.com:Acme/backend.git" })), "api");
  assert.equal(found(detectProject(P, { folderName: "mindcore", remoteUrl: "https://github.com/other/thing" })), "mindcore");
  assert.equal(found(detectProject(P, { folderName: "Web_Site" })), "web-site");
  assert.equal(found(detectProject(P, { folderName: "unknown" })), "none");
  const twins = [...P, { id: "5", name: "Mindcore", slug: "mc", repoUrl: null }];
  assert.equal(found(detectProject(twins, { folderName: "mindcore" })), "ambiguous");
});

// "MEP" and "RE7" tiles: release readiness (Assistant MEP), automated tests (Supervision) and acceptance pipelines (Azure DevOps)
const https = require('https');
const { MEP_BASE_URL, MEP_MYA_BRANCHES, MEP_MYFITECO_BRANCHES, AZURE_DEVOPS_ORG, AZURE_DEVOPS_TOKEN, RE7_MYA_PIPELINES, RE7_MYFITECO_PIPELINES, SUPERVISION_WEB_URL } = require('../config');
const { fetchText } = require('../lib/http');
const { htmlToText } = require('../lib/util');

// Release readiness as shown by the "Assistant MEP" site: its branch page starts with a status card

async function getBranchStatus(project, branch) {
  const url = `${MEP_BASE_URL.replace(/\/$/, '')}/${project}/${branch}`;
  const { status, body: page } = await fetchText(url);
  if (status !== 200) throw new Error(`Assistant MEP a répondu ${status} pour ${project}/${branch}`);
  const card = page.match(/class="merge-status-card ([\w-]+)"[\s\S]*?<strong>([^<]*)<\/strong>\s*<span>([^<]*)<\/span>/);
  if (!card) throw new Error(`Statut introuvable sur la page ${project}/${branch}`);
  return {
    // Short name shown in the tile: "release/amelioration_continue" -> "amelioration"
    branch: branch.replace(/^release\//, '').replace(/^amelioration_continue$/, 'amelioration'),
    ready: !card[1].includes('not'),
    label: htmlToText(card[2]).trim(),
    detail: htmlToText(card[3]).trim(),
    url,
  };
}

// Latest automated test run (Supervision's "Indicateurs" tab), e.g. { date: '2026/11/05-07:18:05', nbScenarios, nbScenariosKO, url }
async function getTestAuto() {
  const { status, body } = await fetchText(`${SUPERVISION_WEB_URL.replace(/\/$/, '')}/api/testauto/getLatest`);
  if (status !== 200) throw new Error(`Supervision a répondu ${status} pour les tests auto`);
  const run = JSON.parse(body);
  return { date: run.date, total: run.nbScenarios, ko: run.nbScenariosKO, url: run.url };
}

// Last runs of an Azure DevOps pipeline, most recent first: { label, url, runs: [{ number, branch, status, result, date, url }] }.
// status is the run state (inProgress, completed...), result its outcome once completed (succeeded, failed...).
const RE7_RUN_COUNT = 10;
async function getLatestRuns(azureProject, label, definitionId) {
  const base = `https://dev.azure.com/${AZURE_DEVOPS_ORG}/${encodeURIComponent(azureProject)}`;
  const res = await fetch(`${base}/_apis/build/builds?definitions=${definitionId}&$top=${RE7_RUN_COUNT}&queryOrder=queueTimeDescending&api-version=7.1`, {
    headers: { Authorization: `Basic ${Buffer.from(`:${AZURE_DEVOPS_TOKEN}`).toString('base64')}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Azure DevOps a répondu ${res.status} pour le pipeline ${definitionId}`);
  const runs = (await res.json()).value.map((run) => ({
    number: run.buildNumber,
    branch: run.sourceBranch.replace(/^refs\/heads\//, ''),
    status: run.status,
    result: run.result ?? null,
    date: run.finishTime || run.startTime || run.queueTime,
    url: run._links.web.href,
  }));
  return { label, url: `${base}/_build?definitionId=${definitionId}`, runs };
}

// RE7 tab: links to the acceptance environment of each followed release branch, per project
const RE7_ENVIRONMENTS = {
  Mya: [
    ['fix', 'https://fix.recette-mya.groupe-fiteco.local/suivi-comptable'],
    ['amelioration', 'https://amelioration_continue.recette-mya.groupe-fiteco.local/suivi-comptable'],
    ['preprod', 'https://preprod.recette-mya.groupe-fiteco.local/suivi-comptable'],
  ],
  MyFiteco: [
    ['fix', 'https://fix.env-recette.groupe-fiteco.local/'],
    ['amelioration', 'https://amelioration_continue.env-recette.groupe-fiteco.local/'],
    ['preprod', 'https://preprod.env-recette.groupe-fiteco.local/'],
  ],
};

// RE7 tab: latest run of each acceptance pipeline of both projects
async function getRe7() {
  if (!AZURE_DEVOPS_TOKEN) throw new Error('AZURE_DEVOPS_TOKEN manquant dans .env');
  const pipelines = (azureProject, value) => Promise.all(value.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const [label, id] = p.split(':').map((s) => s.trim());
    return getLatestRuns(azureProject, label, id);
  }));
  const [mya, myfiteco] = await Promise.all([pipelines('Mya', RE7_MYA_PIPELINES), pipelines('Myfiteco', RE7_MYFITECO_PIPELINES)]);
  return { mya, myfiteco };
}

async function getReleases() {
  const branches = (value) => value.split(',').map((b) => b.trim()).filter(Boolean);
  const project = (name, value) => Promise.all(branches(value).map((b) => getBranchStatus(name, b)));
  const [mya, myfiteco, testAuto, re7] = await Promise.all([
    project('mya', MEP_MYA_BRANCHES),
    project('myfiteco', MEP_MYFITECO_BRANCHES),
    // The tests are only shown next to the title: their failure must not hide the branches
    getTestAuto().catch((err) => ({ error: err.message })),
    // Same for the RE7 tab
    getRe7().catch((err) => ({ error: err.message })),
  ]);
  return { mya, myfiteco, testAuto, re7 };
}

module.exports = { RE7_ENVIRONMENTS, getReleases };

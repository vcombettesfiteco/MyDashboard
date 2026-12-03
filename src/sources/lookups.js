// Shortcut lookups (":" in the search field): people ("ut:"), sites ("site:") and companies ("soc:")
const { LDAP_DOMAIN, LDAP_PORT, LDAP_USERNAME, LDAP_PASSWORD, LDAP_BASE_DN, MONGO_MYFITECO_URI, MONGO_MYFITECO_DB } = require('../config');
const { mongoDb } = require('../lib/mongo');
const { gestinfo } = require('./assistances');

// mongodb and ldapts are loaded on first lookup, to keep the server start fast
const objectId = (id) => new (require('mongodb').ObjectId)(id);
const myfiteco = () => mongoDb(MONGO_MYFITECO_URI, MONGO_MYFITECO_DB, 'MONGO_MYFITECO_URI');

// ---- Person lookup ("ut:" shortcut) ----
// Candidates come from the GestInfo users (utilisat), matched on the start of the last or first name; the user code
// links the sources. The details of one person are shown in three tabs: AD (LDAP), Dia (the DIA companies, as
// synchronised into MyFiteco) and Mongo (MyFiteco accounts and access rights). Each tab is a list of sections, either
// { title, rows: [[label, value]] } or { title, items: [text] }; a tab that fails carries { error } instead.
// Every source also holds secrets (AD azpass, MyFiteco passwords): only the fields listed here are read.

const likePrefix = (word) => word.replace(/[\\%_]/g, '\\$&') + '%';
const formatValue = (value) => {
  if (value === null || value === undefined || value === '') return '—';
  if (value instanceof Date) return value.toLocaleDateString('fr-FR');
  if (typeof value === 'boolean') return value ? 'Oui' : 'Non';
  return String(value);
};
const section = (title, rows) => ({ title, rows: rows.map(([label, value]) => [label, formatValue(value)]) });
const listSection = (title, items, empty) => ({ title: `${title} (${items.length})`, items: items.length ? items : [empty] });

async function searchPeople(query) {
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 3);
  if (!words.length) return [];
  const [rows] = await gestinfo().query(
    `SELECT u.codeutil AS code, u.nomutil AS nom, u.prenutil AS prenom, u.codecabi AS site, u.dateannu AS cancelled
       FROM utilisat u
      WHERE ${words.map(() => '(u.nomutil LIKE ? OR u.prenutil LIKE ?)').join(' AND ')}
      ORDER BY u.dateannu IS NOT NULL, u.nomutil, u.prenutil
      LIMIT 30`,
    words.flatMap((w) => [likePrefix(w), likePrefix(w)]),
  );
  return rows.map((r) => ({ code: r.code, nom: r.nom, prenom: r.prenom, site: r.site, active: !r.cancelled }));
}

// AD: the user whose collaborator code (extensionAttribute6) is the code. Intranet groups are GRP-WP-* and GRP-AUT-*,
// the other groups are listed apart.
const LDAP_ATTRIBUTES = ['sn', 'givenName', 'sAMAccountName', 'mail', 'extensionAttribute6', 'extensionAttribute7', 'title',
  'physicalDeliveryOfficeName', 'company', 'userAccountControl', 'lastLogonTimestamp', 'whenCreated', 'memberOf'];
const fromFileTime = (value) => (Number(value) > 0 ? new Date(Number(value) / 1e4 - 11644473600000) : null);
const fromGeneralizedTime = (value) => {
  const m = String(value || '').match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/);
  return m ? new Date(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6])) : null;
};
async function personFromAd(code) {
  if (!LDAP_DOMAIN || !LDAP_USERNAME) throw new Error('LDAP_DOMAIN et LDAP_USERNAME doivent être définis dans le fichier .env');
  const { Client: LdapClient, EqualityFilter } = require('ldapts');
  const client = new LdapClient({ url: `ldap://${LDAP_DOMAIN}:${LDAP_PORT}`, timeout: 15000, connectTimeout: 8000 });
  try {
    // Account given as "user", "DOMAIN\user" or "user@domain"; a bare name gets the domain of the base DN
    const domain = LDAP_BASE_DN.match(/DC=([^,]+)/gi)?.map((dc) => dc.slice(3)).join('.');
    await client.bind(/[@\\]/.test(LDAP_USERNAME) ? LDAP_USERNAME : `${LDAP_USERNAME}@${domain}`, LDAP_PASSWORD);
    const { searchEntries } = await client.search(LDAP_BASE_DN, {
      scope: 'sub',
      filter: new EqualityFilter({ attribute: 'extensionAttribute6', value: code }),
      attributes: LDAP_ATTRIBUTES,
      sizeLimit: 5,
    });
    if (!searchEntries.length) return { sections: [], empty: `Aucun compte AD avec le code ${code}` };
    const user = searchEntries[0];
    const groups = [].concat(user.memberOf || []).map((dn) => String(dn).match(/^CN=([^,]+)/i)?.[1] || String(dn))
      .sort((a, b) => a.localeCompare(b, 'fr'));
    const intranet = groups.filter((g) => /^GRP-(WP|AUT)-/i.test(g));
    return {
      mail: user.mail || null,
      sections: [
        section('Compte', [
          ['Nom', user.sn],
          ['Prénom', user.givenName],
          ['Code utilisateur', user.extensionAttribute6],
          ['Login', user.sAMAccountName],
          ['Email', user.mail],
          ['Bureau de rattachement', user.extensionAttribute7],
          ['Site', user.physicalDeliveryOfficeName],
          ['Fonction', user.title],
          ['Compte actif', !(Number(user.userAccountControl) & 2)],
          ['Dernière connexion', fromFileTime(user.lastLogonTimestamp)],
          ['Créé le', fromGeneralizedTime(user.whenCreated)],
        ]),
        listSection('Groupes intranet', intranet, 'Aucun groupe intranet (GRP-WP-*, GRP-AUT-*)'),
        listSection('Autres groupes AD', groups.filter((g) => !intranet.includes(g)), 'Aucun autre groupe'),
      ],
    };
  } finally {
    await client.unbind().catch(() => {});
  }
}

// Mongo (MyFiteco): the accounts (by collaborator code, or by the AD mail) and the access rights ("droit") of those
// mails. They fill two tabs: "Dia" (the DIA companies the collaborator can access, synchronised from DIA into
// droit.accesCollabDia) and "Mongo" (accounts, MyFiteco sites and client companies).
const MONGO_USER_FIELDS = [
  ['mail', 'Email'], ['nom', 'Nom'], ['prenom', 'Prénom'], ['codeCollab', 'Code collaborateur'], ['officeCode', 'Site'],
  ['isAdmin', 'Admin'], ['accessMya', 'Accès Mya'], ['isMyaAdmin', 'Admin Mya'], ['isBloquer', 'Bloqué'],
  ['mfa.isActive', 'MFA activé'], ['dateCreation', 'Créé le'], ['dateDernConnex', 'Dernière connexion'], ['dateAnnulation', 'Annulé le'],
];
const MAX_LISTED = 100;
const capped = (items) => (items.length > MAX_LISTED ? [...items.slice(0, MAX_LISTED), `… et ${items.length - MAX_LISTED} autres`] : items);

async function personFromMongo(code, mail) {
  const db = myfiteco();
  const users = await db.collection('utilisateur')
    .find({ $or: [{ codeCollab: code }, ...(mail ? [{ mail }] : [])] }, { projection: Object.fromEntries(MONGO_USER_FIELDS.map(([f]) => [f, 1])) })
    .limit(10).toArray();
  const mails = [...new Set([mail, ...users.map((u) => u.mail)].filter(Boolean))];
  const rights = mails.length
    ? await db.collection('droit').findOne({ mail: { $in: mails } }, { projection: { accesCollab: 1, accesCollabDia: 1, acces: 1 } })
    : null;
  const diaCompanies = rights?.accesCollabDia || [];

  const officeCodes = [...new Set(users.map((u) => u.officeCode).filter(Boolean))];
  const dia = {
    sections: [
      section('Collaborateur', [
        ['Code collaborateur', code],
        ['Bureau de rattachement', officeCodes.join(', ')],
        ['Société DIA par défaut', diaCompanies.filter((c) => c.isDefaut).map((c) => `${c.libelle} (${c.code})`).join(', ')],
      ]),
      listSection('Sociétés accessibles', diaCompanies.map((c) => ({ text: `${c.libelle} (${c.code})`, bold: !!c.isDefaut })), rights ? 'Aucune société DIA (accès pas encore synchronisés)' : 'Aucun droit MyFiteco pour ce collaborateur'),
    ],
  };

  const get = (doc, path) => path.split('.').reduce((v, key) => v?.[key], doc);
  const sections = users.map((u) => section(`Compte ${u.mail || u._id}`, MONGO_USER_FIELDS.map(([f, label]) => [label, get(u, f)])));
  if (rights) {
    // Client companies named from societe (by tenant, then matched on the site); each one opens its "soc:" details.
    // An active company is preferred when several share the same site and tenant.
    const acces = rights.acces || [];
    const listed = acces.slice(0, MAX_LISTED);
    const companies = listed.length
      ? await db.collection('societe').find({ tenant: { $in: [...new Set(listed.map((a) => a.tenant))] } },
        { projection: { raisonSociale: 1, libelle: 1, site: 1, tenant: 1, dateAnnulation: 1 } })
        .sort({ dateAnnulation: 1 }).toArray()
      : [];
    const items = listed.map((a) => {
      const company = companies.find((c) => c.site === a.site && c.tenant === a.tenant);
      const name = company ? company.raisonSociale || company.libelle || '(sans nom)' : null;
      const where = `${a.site} / ${a.tenant}`;
      const text = `${name ? `${name} (${where})` : where}${[1, '1'].includes(a.isDirigeant) ? ' · dirigeant' : ''}`;
      return company ? { text, open: { title: name, subtitle: where, url: `/api/company?id=${company._id}` } } : text;
    });
    if (acces.length > MAX_LISTED) items.push(`… et ${acces.length - MAX_LISTED} autres`);
    sections.push(
      listSection('Sites accessibles', capped([...(rights.accesCollab || [])].sort()), 'Aucun site'),
      listSection('Sociétés accessibles', items, 'Aucune société'),
    );
  }
  const mongo = sections.length ? { sections } : { sections: [], empty: 'Aucun compte ni droit MyFiteco lié (code collaborateur ou email)' };
  return { dia, mongo };
}

async function getPerson(code) {
  const tab = (promise) => promise.catch((err) => ({ error: err.message }));
  const { mail, ...ad } = await tab(personFromAd(code));
  const fromMongo = await personFromMongo(code, mail).catch((err) => ({ dia: { error: err.message }, mongo: { error: err.message } }));
  return { code, tabs: [{ name: 'AD', ...ad }, { name: 'Dia', ...fromMongo.dia }, { name: 'Mongo', ...fromMongo.mongo }] };
}

// ---- Site lookup ("site:" shortcut) ----
// The text typed is part of a site code or name of the MyFiteco "site" collection (78 sites, no need for an index).
// The site documents also hold the Wisebot password: only the fields listed here are read.
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function searchSites(query) {
  const pattern = new RegExp(escapeRegex(query.trim()), 'i');
  const sites = await myfiteco().collection('site')
    .find({ $or: [{ site: pattern }, { nomSite: pattern }] }, { projection: { site: 1, nomSite: 1, region: 1 } })
    .sort({ site: 1 }).limit(30).toArray();
  return sites.map((s) => ({ id: String(s._id), site: s.site, name: s.nomSite || s.site, region: s.region }));
}

async function getSite(id) {
  if (!/^[0-9a-f]{24}$/i.test(id)) throw new Error('Identifiant de site invalide');
  const db = myfiteco();
  const site = await db.collection('site').findOne({ _id: objectId(id) },
    { projection: { site: 1, nomSite: 1, serveurIp: 1, serveurNom: 1, region: 1, groupesAd: 1, cabinetsDia: 1 } });
  if (!site) throw new Error('Site introuvable');
  // DIA companies of the site, named from siteDia
  const cabinets = site.cabinetsDia?.length
    ? await db.collection('siteDia').find({ code: { $in: site.cabinetsDia } }, { projection: { code: 1, libelle: 1 } }).toArray()
    : [];
  return {
    tabs: [{
      name: 'Site',
      sections: [
        section('Site', [
          ['Site', site.site],
          ['Nom', site.nomSite],
          ['Région', site.region],
          ['Serveur (IP)', site.serveurIp],
          ['Serveur (nom)', site.serveurNom],
        ]),
        listSection('Groupes AD', [...(site.groupesAd || [])].sort(), 'Aucun groupe AD'),
        listSection('Cabinets DIA', (site.cabinetsDia || []).map((code) => {
          const cabinet = cabinets.find((c) => c.code === code);
          return cabinet ? `${cabinet.libelle} (${code})` : code;
        }), 'Aucun cabinet DIA'),
      ],
    }],
  };
}

// ---- Company lookup ("soc:" shortcut) ----
// The number typed is a tenant (as typed, or as "db" + 6 digits): candidates come from the MyFiteco
// "societe" collection, labelled with their company name. The details come from societe, then societeDia found by
// the company's idDia (DIA import: type of work) and droit found by its site and tenant (the accounts with
// access to the company, managers flagged). Everything is read from MongoDB, never from the DIA database.
// societe also holds secrets (password, tokens, IBAN): only the fields listed here are read.

async function searchCompanies(query) {
  const text = query.trim();
  const tenants = [text, ...(/^\d+$/.test(text) ? [`db${text.padStart(6, '0')}`] : [])];
  const companies = await myfiteco().collection('societe')
    .find({ tenant: { $in: tenants } },
      { projection: { raisonSociale: 1, libelle: 1, site: 1, tenant: 1, idDia: 1, dateAnnulation: 1 } })
    .sort({ dateAnnulation: 1, raisonSociale: 1 }).limit(30).toArray();
  return companies.map((c) => ({
    id: String(c._id),
    name: c.raisonSociale || c.libelle || '(sans nom)',
    site: c.site,
    tenant: c.tenant,
    idDia: c.idDia,
    active: !c.dateAnnulation,
  }));
}

async function getCompany(id) {
  if (!/^[0-9a-f]{24}$/i.test(id)) throw new Error('Identifiant de société invalide');
  const db = myfiteco();
  const company = await db.collection('societe').findOne({ _id: objectId(id) }, {
    projection: { raisonSociale: 1, libelle: 1, actifMyFiteco: 1, dateAnnulation: 1, site: 1, tenant: 1, idDia: 1,
      'dia.typeTravaux': 1, 'annuairePdp.signer': 1, presentAnnuairePdp: 1 },
  });
  if (!company) throw new Error('Société introuvable');
  const [dia, rights] = await Promise.all([
    company.idDia
      ? db.collection('societeDia').find({ idDia: company.idDia },
        { projection: { typeTravaux: 1, dateAnnulation: 1 } })
        .sort({ dateAnnulation: 1, dateCreation: -1 }).limit(1).next()
      : null,
    // By the company's site and tenant (index acces.site + acces.tenant)
    db.collection('droit').find({ acces: { $elemMatch: { site: company.site, tenant: company.tenant } } },
      { projection: { mail: 1, acces: { $elemMatch: { site: company.site, tenant: company.tenant } } } }).limit(500).toArray(),
  ]);
  const isManager = (r) => [1, '1', true].includes(r.acces?.[0]?.isDirigeant);
  const accounts = rights.filter((r) => r.mail)
    .sort((a, b) => isManager(b) - isManager(a) || a.mail.localeCompare(b.mail))
    .map((r) => ({ text: r.mail + (isManager(r) ? ' · dirigeant' : ''), bold: isManager(r) }));
  return {
    name: company.raisonSociale || company.libelle || '(sans nom)',
    subtitle: `${company.site} / ${company.tenant}`,
    tabs: [{
      name: 'Société',
      sections: [
        section('Société', [
          ['Raison sociale', company.raisonSociale],
          ['Libellé', company.libelle],
          ['Actif MyFiteco', company.actifMyFiteco],
          ["Date d'annulation", company.dateAnnulation],
          ['Site', company.site],
          ['Tenant', company.tenant],
          ['ID DIA', company.idDia],
          ['Type de travaux', dia?.typeTravaux || company.dia?.typeTravaux],
        ]),
        section('Annuaire PDP', [
          ['Présent', !!company.presentAnnuairePdp],
          ['Signé', !!company.annuairePdp?.signer],
        ]),
        listSection('Accès (droits)', accounts, 'Aucun compte n’a accès à cette société'),
      ],
    }],
  };
}

module.exports = { searchPeople, getPerson, searchSites, getSite, searchCompanies, getCompany };

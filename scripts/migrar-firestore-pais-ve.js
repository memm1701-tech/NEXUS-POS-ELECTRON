'use strict';

/**
 * Migración masiva de empresas existentes en Firestore (colección `companies`)
 * para asignar configuración regional por defecto de Venezuela (`VE`) únicamente
 * a los documentos que aún no tengan `codigoPais`.
 *
 * Uso (sin dependencias extra; usa JWT + REST API oficial de Firestore):
 *   1) Simulación (no escribe nada):
 *      node scripts/migrar-firestore-pais-ve.js --service-account ruta/a/serviceAccountKey.json
 *
 *   2) Aplicar cambios reales:
 *      node scripts/migrar-firestore-pais-ve.js --service-account ruta/a/serviceAccountKey.json --apply
 *
 * También acepta la variable de entorno GOOGLE_APPLICATION_CREDENTIALS.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');

const DEFAULTS_VE = Object.freeze({
    codigoPais: 'VE',
    nombrePais: 'Venezuela',
    moneda: 'VES / USD',
    etiquetaDocumentoFiscal: 'RIF'
});

function parseArgs(argv) {
    const out = { apply: false, serviceAccountPath: process.env.GOOGLE_APPLICATION_CREDENTIALS || '' };
    for (let i = 2; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--apply') out.apply = true;
        else if (arg === '--dry-run') out.apply = false;
        else if ((arg === '--service-account' || arg === '-k') && argv[i + 1]) {
            out.serviceAccountPath = argv[++i];
        }
    }
    return out;
}

function base64UrlEncode(input) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function obtenerAccessToken(sa) {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT' };
    const payload = {
        iss: sa.client_email,
        sub: sa.client_email,
        aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
        scope: 'https://www.googleapis.com/auth/datastore'
    };

    const unsigned = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    const signature = base64UrlEncode(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${signature}`;

    const resp = await axios.post(
        sa.token_uri || 'https://oauth2.googleapis.com/token',
        new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion
        }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 }
    );
    return resp.data.access_token;
}

function leerStringField(fields, key) {
    const f = fields && fields[key];
    return (f && typeof f.stringValue === 'string') ? f.stringValue.trim() : '';
}

async function listarCompanias(projectId, token) {
    const docs = [];
    let pageToken = '';
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/companies`;

    do {
        const url = `${baseUrl}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const resp = await axios.get(url, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 20000
        });
        if (Array.isArray(resp.data.documents)) {
            docs.push(...resp.data.documents);
        }
        pageToken = resp.data.nextPageToken || '';
    } while (pageToken);

    return docs;
}

async function actualizarCompaniaVe(docName, fieldsActuales, token) {
    const nuevosFields = {};
    const fieldPaths = [];

    for (const [k, defVal] of Object.entries(DEFAULTS_VE)) {
        const existente = leerStringField(fieldsActuales, k);
        if (!existente) {
            nuevosFields[k] = { stringValue: defVal };
            fieldPaths.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
        }
    }

    if (fieldPaths.length === 0) return false;

    const url = `https://firestore.googleapis.com/v1/${docName}?${fieldPaths.join('&')}`;
    await axios.patch(
        url,
        { fields: nuevosFields },
        { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 }
    );
    return true;
}

async function main() {
    const args = parseArgs(process.argv);
    if (!args.serviceAccountPath) {
        console.error('Falta ruta de Service Account. Usa: --service-account ruta/a/serviceAccountKey.json [--apply]');
        process.exit(1);
    }

    const fullPath = path.resolve(args.serviceAccountPath);
    if (!fs.existsSync(fullPath)) {
        console.error(`Archivo no encontrado: ${fullPath}`);
        process.exit(1);
    }

    const sa = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    const projectId = sa.project_id || 'nexus-pos-75593';
    console.log(`Conectando a Firestore (proyecto: ${projectId}) | modo: ${args.apply ? 'APLICAR CAMBIOS' : 'DRY-RUN (simulación)'}...`);

    const token = await obtenerAccessToken(sa);
    const docs = await listarCompanias(projectId, token);
    console.log(`Total de compañías encontradas: ${docs.length}`);

    let yaTienenPais = 0;
    let candidatas = 0;
    let actualizadas = 0;

    for (const docItem of docs) {
        const id = docItem.name.split('/').pop();
        const fields = docItem.fields || {};
        const codigoPais = leerStringField(fields, 'codigoPais');

        if (codigoPais) {
            yaTienenPais++;
            continue;
        }

        candidatas++;
        const nombreEmpresa = leerStringField(fields, 'companyName') || leerStringField(fields, 'name') || id;
        if (!args.apply) {
            console.log(`  [DRY-RUN] Migraría ${id} (${nombreEmpresa}) -> VE (${DEFAULTS_VE.moneda}, ${DEFAULTS_VE.etiquetaDocumentoFiscal})`);
            continue;
        }

        const ok = await actualizarCompaniaVe(docItem.name, fields, token);
        if (ok) {
            actualizadas++;
            console.log(`  [OK] Migrada ${id} (${nombreEmpresa}) -> VE`);
        }
    }

    console.log('\nResumen:');
    console.log(`  - Ya tenían codigoPais: ${yaTienenPais}`);
    console.log(`  - Sin codigoPais (VE):  ${candidatas}`);
    console.log(`  - Actualizadas hoy:     ${actualizadas}`);
    if (!args.apply && candidatas > 0) {
        console.log('\nEjecuta de nuevo agregando --apply para guardar los cambios en Firestore.');
    }
}

if (require.main === module) {
    main().catch((err) => {
        const detalle = err.response && err.response.data ? JSON.stringify(err.response.data) : err.message;
        console.error('Error en migración Firestore:', detalle);
        process.exit(1);
    });
}

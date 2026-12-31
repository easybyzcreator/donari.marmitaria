import 'dotenv/config';
import express, { Request, Response } from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const FIREBASE_PROJECT_ID = 'app-oliva-marmitaria';
const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

const ORDER_ID_REGEX = /^[A-Za-z0-9_-]{4,64}$/;
const ALLOWED_METHODS = new Set(['pix', 'credit_card', 'debit_card', 'boleto']);

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  pix: 'Pix',
  credit_card: 'Cartão de Crédito',
  debit_card: 'Cartão de Débito',
  boleto: 'Boleto',
  vr_va: 'VR ou VA (na entrega/retirada)'
};

const PAID_ASAAS_STATUSES = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);

function getAsaasConfig() {
  const apiKey = (process.env.ASAAS_API_KEY || '').trim();
  const envRaw = (process.env.ASAAS_ENV || 'sandbox').trim().toLowerCase();
  const environment = envRaw === 'production' || envRaw === 'prod' ? 'production' : 'sandbox';
  const baseUrl = environment === 'production'
    ? 'https://api.asaas.com/v3'
    : 'https://sandbox.asaas.com/api/v3';
  const webhookToken = (process.env.ASAAS_WEBHOOK_TOKEN || '').trim();
  return { apiKey, environment, baseUrl, webhookToken };
}

function getBrazilTodayISO(): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return formatter.format(new Date()); // YYYY-MM-DD
}

function formatAsaasDateToBR(isoDate?: string | null): string {
  if (!isoDate || typeof isoDate !== 'string') return '';
  const clean = isoDate.split('T')[0];
  const parts = clean.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function onlyDigits(val: unknown): string {
  return String(val ?? '').replace(/\D/g, '');
}

function isValidCpf(cpf: string): boolean {
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(cpf[i]) * (10 - i);
  let rev = 11 - (sum % 11);
  if (rev >= 10) rev = 0;
  if (rev !== Number(cpf[9])) return false;
  sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(cpf[i]) * (11 - i);
  rev = 11 - (sum % 11);
  if (rev >= 10) rev = 0;
  return rev === Number(cpf[10]);
}

function isValidCnpj(cnpj: string): boolean {
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;
  const calc = (len: number) => {
    let sum = 0;
    let pos = len - 7;
    for (let i = len; i >= 1; i--) {
      sum += Number(cnpj[len - i]) * pos--;
      if (pos < 2) pos = 9;
    }
    const result = sum % 11 < 2 ? 0 : 11 - (sum % 11);
    return result;
  };
  return calc(12) === Number(cnpj[12]) && calc(13) === Number(cnpj[13]);
}

function isValidCpfCnpj(digits: string): boolean {
  if (digits.length === 11) return isValidCpf(digits);
  if (digits.length === 14) return isValidCnpj(digits);
  return false;
}

function formatCpfCnpj(digits: string): string {
  if (digits.length === 11) {
    return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  }
  if (digits.length === 14) {
    return digits.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  }
  return digits;
}

function safeHttpsUrl(url: unknown): string {
  if (typeof url !== 'string' || !url.trim()) return '';
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// --- Firestore REST helpers (no service account file needed for public/open order rules) ---
function toFirestoreValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(v: any): any {
  if (!v || typeof v !== 'object') return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in v) {
    const obj: Record<string, any> = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      obj[k] = fromFirestoreValue(val);
    }
    return obj;
  }
  return undefined;
}

async function getFirestoreOrder(orderId: string): Promise<Record<string, any> | null> {
  const res = await fetch(`${FIRESTORE_BASE_URL}/pedidos/${encodeURIComponent(orderId)}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Falha ao consultar pedido no banco de dados (HTTP ${res.status}).`);
  }
  const doc = await res.json();
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    data[k] = fromFirestoreValue(v);
  }
  return data;
}

async function patchFirestoreOrder(orderId: string, updates: Record<string, any>): Promise<void> {
  const cleanEntries = Object.entries(updates).filter(([, v]) => v !== undefined);
  if (cleanEntries.length === 0) return;

  const maskParams = cleanEntries
    .map(([k]) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
    .join('&');
  const fields: Record<string, any> = {};
  for (const [k, v] of cleanEntries) {
    fields[k] = toFirestoreValue(v);
  }

  const res = await fetch(
    `${FIRESTORE_BASE_URL}/pedidos/${encodeURIComponent(orderId)}?${maskParams}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields })
    }
  );
  if (!res.ok) {
    throw new Error(`Falha ao atualizar pedido no banco de dados (HTTP ${res.status}).`);
  }
}

// --- Asaas REST helper ---
async function asaasFetch(endpointPath: string, options: RequestInit = {}) {
  const { apiKey, baseUrl } = getAsaasConfig();
  if (!apiKey) {
    throw new Error('ASAAS_API_KEY não configurada no servidor.');
  }
  const res = await fetch(`${baseUrl}${endpointPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'Donari-Cardapio/1.0',
      'access_token': apiKey,
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const apiMsg = json?.errors?.[0]?.description || json?.message || `Erro HTTP ${res.status} no Asaas`;
    const err = new Error(apiMsg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json;
}

function mapAsaasStatusToAppLabel(status: string): string {
  switch (status) {
    case 'RECEIVED':
    case 'RECEIVED_IN_CASH':
      return 'Recebido';
    case 'CONFIRMED':
      return 'Confirmado';
    case 'PENDING':
      return 'Aguardando Pagamento';
    case 'OVERDUE':
      return 'Vencido';
    case 'REFUNDED':
    case 'REFUND_REQUESTED':
    case 'REFUND_IN_PROGRESS':
      return 'Estornado';
    case 'CHARGEBACK_REQUESTED':
    case 'CHARGEBACK_DISPUTE':
    case 'AWAITING_CHARGEBACK_REVERSAL':
      return 'Contestação';
    case 'AWAITING_RISK_ANALYSIS':
      return 'Em Análise';
    default:
      return status || 'Pendente';
  }
}

function mapAsaasBillingTypeToLabel(billingType?: string, fallbackMethod?: string): string {
  if (billingType === 'PIX') return 'Pix';
  if (billingType === 'BOLETO') return 'Boleto';
  if (billingType === 'CREDIT_CARD') return 'Cartão de Crédito';
  if (billingType === 'DEBIT_CARD') return 'Cartão de Débito';
  if (fallbackMethod && PAYMENT_METHOD_LABELS[fallbackMethod]) {
    return PAYMENT_METHOD_LABELS[fallbackMethod];
  }
  return billingType === 'UNDEFINED' ? 'Cartão / Pix / Boleto' : (billingType || 'Online');
}

function buildOrderPaymentUpdateFromAsaas(
  payment: any,
  existingOrder: Record<string, any>,
  options: {
    environment: string;
    billingMethod?: string;
    cpfCnpjFormatted?: string;
    pixData?: { encodedImage?: string; payload?: string } | null;
  }
): Record<string, any> {
  const status = String(payment.status || 'PENDING').toUpperCase();
  const isPaid = PAID_ASAAS_STATUSES.has(status);
  const value = Number(payment.value || existingOrder.total || 0);
  const paidValue = isPaid ? value : 0;
  const dueDateISO = payment.dueDate || getBrazilTodayISO();
  const confirmedDateISO = payment.confirmedDate || payment.clientPaymentDate || payment.paymentDate || '';
  const billingMethod = options.billingMethod || existingOrder.paymentMethod || '';
  const methodLabel = mapAsaasBillingTypeToLabel(payment.billingType, billingMethod);
  const nowIso = new Date().toISOString();

  const update: Record<string, any> = {
    asaasPaymentId: String(payment.id || ''),
    asaasCustomerId: String(payment.customer || existingOrder.asaasCustomerId || ''),
    asaasStatus: status,
    asaasStatusLabel: mapAsaasStatusToAppLabel(status),
    asaasBillingType: String(payment.billingType || ''),
    asaasInvoiceUrl: safeHttpsUrl(payment.invoiceUrl || existingOrder.asaasInvoiceUrl),
    asaasBankSlipUrl: safeHttpsUrl(payment.bankSlipUrl || existingOrder.asaasBankSlipUrl),
    asaasValue: value,
    asaasNetValue: Number(payment.netValue || 0),
    asaasPaidValue: paidValue,
    asaasDueDate: formatAsaasDateToBR(dueDateISO),
    asaasConfirmedDate: confirmedDateISO ? formatAsaasDateToBR(confirmedDateISO) : '',
    asaasLastSyncedAt: nowIso,
    asaasEnvironment: options.environment,
    paymentModality: 'full',
    paymentMethodLabel: methodLabel,
    asaasInstallments: [
      {
        number: 1,
        value,
        dueDate: formatAsaasDateToBR(dueDateISO),
        confirmedDate: confirmedDateISO ? formatAsaasDateToBR(confirmedDateISO) : '',
        status,
        statusLabel: mapAsaasStatusToAppLabel(status),
        isPaid,
        invoiceUrl: safeHttpsUrl(payment.invoiceUrl || existingOrder.asaasInvoiceUrl)
      }
    ]
  };

  if (options.billingMethod) {
    update.paymentMethod = options.billingMethod;
  }
  if (options.cpfCnpjFormatted) {
    update.customerCpfCnpj = options.cpfCnpjFormatted;
  }
  if (options.pixData) {
    update.asaasPixQrCode = options.pixData.encodedImage || '';
    update.asaasPixPayload = options.pixData.payload || '';
  }
  if (isPaid) {
    update.paymentStatus = 'full';
  }

  return update;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/asaas/config-status', (_req: Request, res: Response) => {
    const { apiKey, environment } = getAsaasConfig();
    res.json({
      configured: Boolean(apiKey),
      environment
    });
  });

  app.post('/api/asaas/create-charge', async (req: Request, res: Response) => {
    try {
      const { apiKey, environment } = getAsaasConfig();
      if (!apiKey) {
        res.status(503).json({
          error: 'Integração de pagamento indisponível no momento (chave ASAAS_API_KEY não configurada).'
        });
        return;
      }

      const orderId = String(req.body?.orderId || '').trim();
      const billingMethod = String(req.body?.billingMethod || '').trim();
      const cpfCnpjDigits = onlyDigits(req.body?.cpfCnpj);

      if (!ORDER_ID_REGEX.test(orderId)) {
        res.status(400).json({ error: 'Identificador do pedido inválido.' });
        return;
      }
      if (!ALLOWED_METHODS.has(billingMethod)) {
        res.status(400).json({ error: 'Forma de pagamento inválida.' });
        return;
      }
      if (!isValidCpfCnpj(cpfCnpjDigits)) {
        res.status(400).json({ error: 'Por favor, informe um CPF ou CNPJ válido.' });
        return;
      }

      const order = await getFirestoreOrder(orderId);
      if (!order) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      const orderTotal = Number(Number(order.total || 0).toFixed(2));
      if (!Number.isFinite(orderTotal) || orderTotal <= 0) {
        res.status(400).json({ error: 'Valor do pedido inválido para cobrança online.' });
        return;
      }

      // Reuse existing pending charge if order, value, and method match
      if (
        order.asaasPaymentId &&
        order.asaasEnvironment === environment &&
        order.paymentMethod === billingMethod &&
        Number(Number(order.asaasValue || 0).toFixed(2)) === orderTotal &&
        order.asaasInvoiceUrl &&
        ['PENDING', 'AWAITING_RISK_ANALYSIS'].includes(String(order.asaasStatus || '').toUpperCase())
      ) {
        res.json({
          paymentId: order.asaasPaymentId,
          status: order.asaasStatus,
          invoiceUrl: order.asaasInvoiceUrl,
          bankSlipUrl: order.asaasBankSlipUrl || '',
          pixQrCode: order.asaasPixQrCode || '',
          pixPayload: order.asaasPixPayload || '',
          value: orderTotal,
          billingMethod,
          environment
        });
        return;
      }

      // Find or create customer in Asaas
      let customerId = '';
      const searchRes = await asaasFetch(`/customers?cpfCnpj=${encodeURIComponent(cpfCnpjDigits)}`);
      if (Array.isArray(searchRes?.data) && searchRes.data.length > 0) {
        customerId = String(searchRes.data[0].id || '');
      }

      const phoneDigits = onlyDigits(order.phone);
      const mobilePhone = phoneDigits.length > 11 && phoneDigits.startsWith('55')
        ? phoneDigits.slice(2)
        : phoneDigits;

      if (!customerId) {
        const customerPayload: Record<string, any> = {
          name: String(order.customerName || 'Cliente').slice(0, 100),
          cpfCnpj: cpfCnpjDigits
        };
        if (order.email && String(order.email).includes('@')) {
          customerPayload.email = String(order.email).trim();
        }
        if (mobilePhone.length >= 10 && mobilePhone.length <= 11) {
          customerPayload.mobilePhone = mobilePhone;
        }
        if (order.street) customerPayload.address = String(order.street).slice(0, 100);
        if (order.number) customerPayload.addressNumber = String(order.number).slice(0, 20);
        if (order.neighborhood) customerPayload.province = String(order.neighborhood).slice(0, 60);

        const createdCustomer = await asaasFetch('/customers', {
          method: 'POST',
          body: JSON.stringify(customerPayload)
        });
        customerId = String(createdCustomer?.id || '');
      }

      if (!customerId) {
        throw new Error('Não foi possível registrar o cliente no Asaas.');
      }

      // Map method to Asaas billingType.
      // Per Asaas official docs, DEBIT_CARD must use UNDEFINED or CREDIT_CARD so the customer pays on invoiceUrl.
      const asaasBillingType =
        billingMethod === 'pix'
          ? 'PIX'
          : billingMethod === 'boleto'
            ? 'BOLETO'
            : billingMethod === 'credit_card'
              ? 'CREDIT_CARD'
              : 'UNDEFINED';

      const dueDate = getBrazilTodayISO();
      const paymentPayload: Record<string, any> = {
        customer: customerId,
        billingType: asaasBillingType,
        value: orderTotal,
        dueDate,
        description: `Pedido ${orderId.slice(0, 10)} - ${String(order.customerName || 'Cliente').slice(0, 60)}`,
        externalReference: orderId
      };

      const payment = await asaasFetch('/payments', {
        method: 'POST',
        body: JSON.stringify(paymentPayload)
      });

      let pixData: { encodedImage?: string; payload?: string } | null = null;
      if (billingMethod === 'pix' && payment?.id) {
        try {
          pixData = await asaasFetch(`/payments/${encodeURIComponent(String(payment.id))}/pixQrCode`);
        } catch (pixErr) {
          console.warn('Não foi possível obter QR Code Pix inline:', pixErr instanceof Error ? pixErr.message : pixErr);
        }
      }

      const cpfCnpjFormatted = formatCpfCnpj(cpfCnpjDigits);
      const orderUpdate = buildOrderPaymentUpdateFromAsaas(payment, order, {
        environment,
        billingMethod,
        cpfCnpjFormatted,
        pixData
      });

      await patchFirestoreOrder(orderId, orderUpdate);

      res.json({
        paymentId: orderUpdate.asaasPaymentId,
        status: orderUpdate.asaasStatus,
        invoiceUrl: orderUpdate.asaasInvoiceUrl,
        bankSlipUrl: orderUpdate.asaasBankSlipUrl,
        pixQrCode: pixData?.encodedImage || '',
        pixPayload: pixData?.payload || '',
        value: orderTotal,
        billingMethod,
        environment
      });
    } catch (err: any) {
      console.error('Erro ao criar cobrança Asaas:', err?.message || err);
      const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
      res.status(status).json({
        error: err?.message || 'Erro ao gerar cobrança no Asaas.'
      });
    }
  });

  app.post('/api/asaas/sync-order/:orderId', async (req: Request, res: Response) => {
    try {
      const { apiKey, environment } = getAsaasConfig();
      if (!apiKey) {
        res.status(503).json({ error: 'ASAAS_API_KEY não configurada no servidor.' });
        return;
      }

      const orderId = String(req.params.orderId || '').trim();
      if (!ORDER_ID_REGEX.test(orderId)) {
        res.status(400).json({ error: 'ID do pedido inválido.' });
        return;
      }

      const order = await getFirestoreOrder(orderId);
      if (!order) {
        res.status(404).json({ error: 'Pedido não encontrado.' });
        return;
      }

      const paymentId = String(order.asaasPaymentId || '').trim();
      if (!paymentId || !ORDER_ID_REGEX.test(paymentId)) {
        res.status(400).json({ error: 'Este pedido ainda não possui cobrança online no Asaas.' });
        return;
      }

      const payment = await asaasFetch(`/payments/${encodeURIComponent(paymentId)}`);
      let pixData: { encodedImage?: string; payload?: string } | null = null;
      if (
        String(payment.billingType || '').toUpperCase() === 'PIX' &&
        !PAID_ASAAS_STATUSES.has(String(payment.status || '').toUpperCase())
      ) {
        try {
          pixData = await asaasFetch(`/payments/${encodeURIComponent(paymentId)}/pixQrCode`);
        } catch {
          pixData = null;
        }
      }

      const orderUpdate = buildOrderPaymentUpdateFromAsaas(payment, order, {
        environment,
        pixData
      });
      await patchFirestoreOrder(orderId, orderUpdate);

      res.json({
        ok: true,
        orderId,
        update: orderUpdate
      });
    } catch (err: any) {
      console.error('Erro ao sincronizar status Asaas:', err?.message || err);
      res.status(500).json({
        error: err?.message || 'Erro ao atualizar status no Asaas.'
      });
    }
  });

  app.post('/api/asaas/webhook', async (req: Request, res: Response) => {
    try {
      const { webhookToken, environment, apiKey } = getAsaasConfig();
      if (!webhookToken) {
        res.status(503).json({ error: 'Webhook não configurado.' });
        return;
      }

      const receivedToken = String(req.header('asaas-access-token') || '').trim();
      if (!receivedToken || !constantTimeEquals(receivedToken, webhookToken)) {
        res.status(401).json({ error: 'Token de webhook inválido.' });
        return;
      }

      const paymentPayload = req.body?.payment;
      const paymentId = String(paymentPayload?.id || '').trim();
      const orderId = String(paymentPayload?.externalReference || '').trim();

      if (!ORDER_ID_REGEX.test(paymentId) || !ORDER_ID_REGEX.test(orderId)) {
        // Acknowledge unrelated events so Asaas stops retrying
        res.status(200).json({ received: true, ignored: true });
        return;
      }

      const order = await getFirestoreOrder(orderId);
      if (!order) {
        res.status(200).json({ received: true, ignored: true });
        return;
      }

      // Re-fetch directly from Asaas API to verify status & amounts
      let verifiedPayment = paymentPayload;
      if (apiKey) {
        verifiedPayment = await asaasFetch(`/payments/${encodeURIComponent(paymentId)}`);
      }

      const orderUpdate = buildOrderPaymentUpdateFromAsaas(verifiedPayment, order, {
        environment
      });
      await patchFirestoreOrder(orderId, orderUpdate);

      res.status(200).json({ received: true, orderId, status: orderUpdate.asaasStatus });
    } catch (err: any) {
      console.error('Erro no webhook Asaas:', err?.message || err);
      res.status(500).json({ error: 'Erro ao processar notificação de pagamento.' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor rodando em http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(err => {
  console.error('Falha ao iniciar servidor:', err);
  process.exit(1);
});

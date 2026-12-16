export class CampusCloudClient {
  constructor({ baseUrl, accessToken = null, fetchImpl = globalThis.fetch }) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.accessToken = accessToken;
    this.fetchImpl = fetchImpl;
  }

  setAccessToken(token) {
    this.accessToken = token;
  }

  async request(method, path, { body = undefined, headers = {}, idempotencyKey = null } = {}) {
    const reqHeaders = {
      Accept: 'application/json',
      ...headers
    };
    if (this.accessToken) {
      reqHeaders.Authorization = `Bearer ${this.accessToken}`;
    }
    if (idempotencyKey) {
      reqHeaders['Idempotency-Key'] = idempotencyKey;
    }
    if (body !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    // 内置方法使用完整服务路径，兼容已带 API 前缀的地址及反向代理子目录。
    const base = path === '/healthz' || path.startsWith('/api/v1/')
      ? this.baseUrl.replace(/(?<!\/)\/api(?:\/v1)?$/, '')
      : this.baseUrl;
    const res = await this.fetchImpl(`${base}${path}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json();
    return { status: res.status, ...json };
  }

  getHealth() {
    return this.request('GET', '/healthz');
  }

  startOidcLogin(payload) {
    return this.request('POST', '/api/v1/auth/mobile/start', { body: payload });
  }

  exchangeAppTicket(payload) {
    return this.request('POST', '/api/v1/auth/mobile/exchange', { body: payload });
  }

  getWalletSummary() {
    return this.request('GET', '/api/v1/me/wallet');
  }

  // 订单由服务端生成。旧方法保持异步接口，不能把下单请求转成创建预约。
  async createReservationOrder() {
    throw new Error('不支持直接创建预约订单，请在预约执行后查询本人账单');
  }

  listReservationOrders() {
    return this.request('GET', '/api/v1/me/orders');
  }

  async getReservationOrder(orderId) {
    const result = await this.listReservationOrders();
    if (!result.ok) return result;
    const orders = result.data?.orders;
    if (!Array.isArray(orders)) throw new TypeError('本人账单响应缺少订单列表');
    const order = orders.find(item => item.id === orderId);
    if (order) return { ...result, data: order };
    return {
      status: 404, ok: false, code: 'NOT_FOUND', request_id: result.request_id, meta: result.meta,
      error: { code: 'NOT_FOUND', message: '本人账单中未找到该订单', retryable: false }
    };
  }

  listParcels() {
    return this.request('GET', '/api/v1/parcels');
  }

  upsertParcel(payload) {
    return this.request('POST', '/api/v1/parcels/imports', { body: payload });
  }

  listPlugins() {
    return this.request('GET', '/api/v1/plugins/registry');
  }
}

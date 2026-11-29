const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const fetchFromLoopback = globalThis.fetch;

// 预约只读预热也可能触发 fetch。测试可替换 fetch 注入学校回执，
// 原始传输仅接受回环地址，且不会跟随重定向发出新的请求。
globalThis.fetch = async function isolatedTestFetch(input, init) {
  const request = input instanceof Request ? input : null;
  const destination = new URL(request?.url ?? input);
  if (!loopbackHosts.has(destination.hostname)) {
    throw new Error("Cloud 测试网络仅允许回环地址");
  }
  const redirect = init?.redirect ?? request?.redirect;
  return fetchFromLoopback(input, { ...init, redirect: redirect === "manual" ? "manual" : "error" });
};

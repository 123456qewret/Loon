// v6.8 · Sub-Store 普通远程文件 → 脚本操作 → 链接。
// name 用英文逗号分隔，顺序与输入 URL 一致；file 为模板文件名或 HTTP(S) 地址。
// 仅整合 DNS、hosts 与 Fake-IP 排除项，不从来源导入节点。
async function operator(input) {
  const args = typeof $arguments === 'object' && $arguments || {};
  const LOCAL_DNS = '127.0.0.1:1053';
  const POLICY_MODE = 'normal'; // split：无 hosts 节点使用专用策略。
  const TEMPLATE_NODE_SOURCES = {}; // 额外模板节点也可直接在模板中写精确 DNS 策略。
  const isObject = value =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const has = (obj, key) =>
    isObject(obj) && Object.prototype.hasOwnProperty.call(obj, key);
  const norm = value => value.trim().toLowerCase().replace(/\.$/, '');
  const dump = value => ProxyUtils.yaml.safeDump(value, {
    indent: 2, noArrayIndent: false, lineWidth: -1, noRefs: true,
  });
  const fail = message => { throw new Error(message); };
  const warnings = new Set();
  if (!['split', 'normal'].includes(POLICY_MODE)) fail('POLICY_MODE 只能为 split 或 normal。');

  if (!isObject(input) || !Array.isArray(input.$files)) {
    fail('请使用「文件」脚本操作，不要放入节点订阅操作。');
  }
  if (['mihomoConfig', 'mihomoProfile'].includes(input.$file?.type) ||
      ['localFirst', 'remoteFirst'].includes(input.$file?.mergeSources)) {
    fail('请使用普通远程文件，并关闭本地/远程内容合并。');
  }
  let names = args.name;
  if (typeof names === 'string') {
    const text = names.trim();
    if (text.startsWith('[')) {
      try { names = JSON.parse(text); } catch (_) { fail('name 应为来源名或 JSON 字符串数组。'); }
    } else {
      names = text.split(',');
    }
  }
  if (!Array.isArray(names) || !names.length || names.some(name =>
    typeof name !== 'string' || !name.trim() || /[\r\n]/.test(name)
  )) fail('name 请用英文逗号分隔来源名，不得含空项或换行。');
  const sourceNames = names.map(name => name.trim());
  if (new Set(sourceNames).size !== sourceNames.length) fail('name 中的来源名不能重复。');
  if (input.$files.length !== sourceNames.length) {
    fail('远程文件数量与 name 中的来源数不一致，请检查 URL 顺序和名称。');
  }
  if (typeof ProxyUtils.isIP !== 'function') {
    fail('当前后端缺少 ProxyUtils.isIP，请更新 Sub-Store 后端。');
  }

  const isIP = value => typeof value === 'string' &&
    !!ProxyUtils.isIP(value.trim().replace(/^\[([^\]]+)\]$/, '$1'));

  function domainOf(value) {
    if (typeof value !== 'string' || isIP(value)) return null;
    const text = norm(value);
    return text && !/[\s/:?#@*+,\[\]{}]/.test(text) &&
      !text.startsWith('.') && !text.includes('..') ? text : null;
  }

  function dnsList(value, source, externalOnly = false) {
    const list = typeof value === 'string' ? [value] : value;
    if (!Array.isArray(list) || !list.length || list.some(item =>
      typeof item !== 'string' || !item.trim()
    )) fail(`${source}：DNS 必须是非空字符串或非空字符串数组。`);

    const result = [...new Set(list.map(item => item.trim()))];

    // 本地转发入口不应被直接复制为外部上游。
    if (externalOnly && result.some(item =>
      /^(?:(?:udp|tcp|tls|https?|quic|h3):\/\/)?(?:localhost|127(?:\.\d+){3}|\[::1\]|::1)(?=[:/#]|$)/i.test(item)
    )) {
      fail(`${source}：nameserver 包含回环地址，需要人工确认，已停止生成。`);
    }

    if (result.some(item => item.includes('#') || item === 'system')) {
      warnings.add('DNS 含附加参数或 system，请核对代理/接口及本机 DNS 依赖。');
    }
    return result;
  }

  const file = typeof args.file === 'string' && args.file.trim();
  if (!file || /[\r\n]/.test(file)) fail('file 必须是模板文件名或 HTTP(S) 地址。');
  let template;
  if (/^https?:\/\//i.test(file)) {
    try { template = await ProxyUtils.download(file); }
    catch (_) { fail('远程模板下载失败，请检查 file 地址及后端网络。'); }
  } else {
    if (file === input.$file?.name) fail('file 不能引用当前输出文件。');
    if (!$substore.read('files')?.some(entry => entry.name === file)) fail('file 指定的模板文件不存在。');
    let parts;
    try {
      // 读取 Sub-Store 解析后的原始正文，不执行模板文件自己的脚本操作。
      const raw = await produceArtifact({ type: 'file', name: file, produceType: 'raw', noFlow: true });
      parts = JSON.parse(raw);
    } catch (_) { fail('模板文件读取失败，请检查其来源及内容。'); }
    if (!Array.isArray(parts) || parts.length !== 1) fail('模板文件必须提供一份完整 YAML。');
    template = parts[0];
  }
  if (typeof template !== 'string' || !template.trim()) fail('file 指定的模板为空。');
  let output;
  try {
    // 解除 YAML 锚点共享引用，避免修改 dns 时连带改动模板中的其他字段。
    output = JSON.parse(JSON.stringify(ProxyUtils.yaml.safeLoad(template)));
  } catch (_) {
    fail('模板 YAML 解析失败，请检查语法或重复键。');
  }

  if (!isObject(output) || !isObject(output.dns)) {
    fail('模板必须是包含 dns 映射对象的完整 Mihomo YAML。');
  }

  const portMatch = /^(?:127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(LOCAL_DNS);
  if (!portMatch || Number(portMatch[1]) < 1 || Number(portMatch[1]) > 65535) {
    fail('LOCAL_DNS 必须是有效的本地地址，例如 127.0.0.1:1053。');
  }

  for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
    if (output.dns[key] != null && !isObject(output.dns[key])) {
      fail('模板中的 dns.' + key + ' 必须是映射对象。');
    }
  }
  if (output.hosts != null && !isObject(output.hosts)) {
    fail('模板 hosts 必须是映射对象。');
  }

  const templateNS = dnsList(output.dns.nameserver, '模板 dns.nameserver');

  // 仅以下连接入口由脚本统一维护，其他普通 DNS 设置保留模板值。
  output.dns.enable = true;
  output.dns['use-hosts'] = true;
  output.dns.listen = LOCAL_DNS;
  output.dns['proxy-server-nameserver'] = ['udp://' + LOCAL_DNS];

  const hosts = new Map();
  const normalPolicy = new Map();
  const proxyPolicy = new Map();

  function addPolicy(table, key, values, source) {
    key = domainOf(key) || key;
    const signature = JSON.stringify([...values].sort());
    const previous = table.get(key);
    if (previous && previous.signature !== signature) {
      fail(`DNS 策略冲突：${key}；来源 ${previous.source} / ${source}。`);
    }
    if (!previous) {
      table.set(key, { values: [...values], signature, source });
    }
  }

  function addHost(rawKey, value, source) {
    const key = norm(rawKey);
    const alias = typeof value === 'string' && !isIP(value);

    if (!key || /[\s/:?#@,\[\]{}]/.test(key)) {
      fail(`${source}：无效 hosts 键。`);
    }
    if (alias && (!domainOf(key) || !domainOf(value))) {
      fail(`${source}：${key} 不是精确域名别名；本版不自动处理通配符域名重定向。`);
    }
    if (!alias && !(isIP(value) ||
        (Array.isArray(value) && value.length && value.every(isIP)))) {
      fail(`${source}：${key} 的 hosts 值不是域名、IP 或 IP 数组。`);
    }

    const signature = alias
      ? JSON.stringify(['domain', norm(value)])
      : JSON.stringify([
          'ip',
          [...new Set(
            (Array.isArray(value) ? value : [value]).map(v => v.trim())
          )].sort(),
        ]);

    const previous = hosts.get(key);
    if (previous && previous.signature !== signature) {
      fail(`hosts 冲突：${key}；来源 ${previous.source} / ${source}。`);
    }

    // 保留机场原始键值，不把别名改成 IP，不展开改写 hosts 链。
    if (!previous) {
      hosts.set(key, { rawKey, value, alias, signature, source });
    }
  }

  for (const [key, value] of Object.entries(output.hosts || {})) {
    addHost(key, value, '自用模板');
  }
  for (const [key, value] of Object.entries(
    output.dns['nameserver-policy'] || {}
  )) {
    addPolicy(normalPolicy, key, dnsList(value, '自用模板'), '自用模板');
  }

  // 保留自用节点策略；不要把上次自动生成的机场条目固化进模板。
  for (const [key, value] of Object.entries(
    output.dns['proxy-server-nameserver-policy'] || {}
  )) {
    addPolicy(proxyPolicy, key, dnsList(value, '自用模板'), '自用模板');
  }
  const hasBroadProxyPolicy = [...proxyPolicy.keys()].some(key => !domainOf(key));
  const templateProxyDomains = [...proxyPolicy.keys()].filter(domainOf);

  // 只读取节点连接端点，不把 SNI、WS Host、DNS 地址当成节点 server。
  function collectServers(config, source, allowRemote) {
    const servers = new Set();
    let nodeCount = 0;
    const addServer = (value, location) => {
      if (typeof value !== 'string' || !value.trim() ||
          (!isIP(value) && !domainOf(value))) {
        fail(`${source}：${location} 不是纯域名或 IP。`);
      }
      servers.add(domainOf(value) || value.trim());
    };
    const scan = (nodes, location) => {
      if (!Array.isArray(nodes)) fail(`${source}：${location} 必须是数组。`);
      nodes.forEach((node, index) => {
        const at = location + '[' + index + ']';
        if (!isObject(node)) fail(`${source}：${at} 不是节点对象。`);
        nodeCount++;
        let endpointCount = 0;
        if (has(node, 'server')) {
          addServer(node.server, at + '.server');
          endpointCount++;
        }
        if (String(node.type).toLowerCase() === 'wireguard' && node.peers != null) {
          if (!Array.isArray(node.peers)) fail(`${source}：${at}.peers 必须是数组。`);
          node.peers.forEach((peer, peerIndex) => {
            addServer(peer?.server, at + '.peers[' + peerIndex + '].server');
            endpointCount++;
          });
        }
        if (!endpointCount && ![
          'direct', 'reject', 'reject-drop', 'dns', 'pass', 'compatible',
        ].includes(String(node.type).toLowerCase())) {
          fail(`${source}：${at} 缺少 server，已停止以免静默漏掉节点。`);
        }
      });
    };
    if (config.proxies != null) scan(config.proxies, 'proxies');
    if (config['proxy-providers'] != null && !isObject(config['proxy-providers'])) {
      fail(`${source}：proxy-providers 必须是映射对象。`);
    }
    for (const [name, provider] of Object.entries(config['proxy-providers'] || {})) {
      if (!isObject(provider)) fail(`${source}：provider ${name} 不是对象。`);
      const remote = provider.type === 'http' || provider.type === 'file' ||
        has(provider, 'url') || has(provider, 'path');
      if (remote || !Array.isArray(provider.payload)) {
        if (!allowRemote) {
          fail(`${source}：provider ${name} 需要外部内容；请提供已展开的原始完整配置，不能只靠 payload 兜底。`);
        }
        warnings.add('模板存在未展开的 provider；请确保其节点包含在机场原始输入中。');
      }
      if (provider.payload != null) scan(provider.payload, 'proxy-providers.' + name + '.payload');
    }
    return { servers: [...servers], nodeCount };
  }

  const records = Array.from(input.$files, (raw, index) => {
    const source = sourceNames[index];
    let config;

    try {
      if (typeof raw !== 'string' || !raw.trim()) throw new Error();
      config = ProxyUtils.yaml.safeLoad(raw);
      if (!isObject(config)) throw new Error();
    } catch (_) {
      fail(`${source}：正文为空或 YAML 解析失败，已停止生成。`);
    }

    if (!Array.isArray(config.proxies) &&
        !(isObject(config['proxy-providers']) && Object.keys(config['proxy-providers']).length)) {
      fail(`${source}：缺少 proxies / 内联 provider；输入必须是机场原始完整配置，不是提取报告。`);
    }
    if (config.hosts != null && !isObject(config.hosts)) {
      fail(`${source}：hosts 不是映射对象。`);
    }

    // 完整使用机场 nameserver；公共 DNS 同样可能是节点解析必需的上游。
    const ns = dnsList(config.dns?.nameserver, source, true);
    const sourceHosts = config.hosts || {};

    for (const [key, value] of Object.entries(sourceHosts)) {
      addHost(key, value, source);
    }

    const { servers, nodeCount } = collectServers(config, source, false);

    const extra = [
      'nameserver-policy',
      'proxy-server-nameserver-policy',
      'fallback',
    ].filter(key => has(config.dns, key));

    if (extra.length) {
      warnings.add(
        `未导入源配置的 ${extra.join('、')}，上游统一取 nameserver。`
      );
    }

    return {
      source,
      ns,
      sourceHosts,
      servers,
      nodeCount,
    };
  });

  // hosts 按 Mihomo DomainTrie 的精确标签 > * > 前导点后缀顺序匹配。
  // 通配 IP 映射也属于“有 hosts”，不能用 Map.has(完整域名) 判断。
  const hostTrie = { children: new Map() };
  function insertHost(pattern, row) {
    let node = hostTrie;
    for (const label of pattern.split('.').reverse()) {
      if (!node.children.has(label)) node.children.set(label, { children: new Map() });
      node = node.children.get(label);
    }
    if (node.row && node.row.signature !== row.signature) fail('hosts 通配模式含冲突的等价键。');
    node.row = row;
  }
  for (const [key, row] of hosts) {
    const labels = key.split('.');
    if (labels.some((label, i) =>
      (!label && i !== 0) || (label.includes('*') && label !== '*') ||
      (label.includes('+') && !(label === '+' && i === 0 && labels.length > 1)))) {
      fail(`${row.source}：无效 hosts 通配模式 ${key}。`);
    }
    if (key.startsWith('+.')) {
      insertHost(key.slice(2), row);
      insertHost(key.slice(1), row);
    } else {
      insertHost(key, row);
    }
  }
  function lookupHost(domain) {
    const labels = norm(domain).split('.').reverse();
    const search = (node, i) => {
      if (i === labels.length) return node.row;
      for (const label of [labels[i], '*']) {
        const child = node.children.get(label);
        if (child) {
          const found = search(child, i + 1);
          if (found) return found;
        }
      }
      return node.children.get('')?.row;
    };
    return search(hostTrie, 0);
  }

  // A→B→C 找到 C；终点是固定 IP 时不需要上游策略。
  function resolveHost(start) {
    const seen = new Set();
    let current = norm(start);

    while (lookupHost(current)) {
      if (seen.has(current)) {
        fail(`hosts 存在别名循环：${current}。`);
      }
      seen.add(current);

      const record = lookupHost(current);
      if (!record.alias) return null;
      current = norm(record.value);
    }
    return current;
  }

  for (const [key, record] of hosts) {
    if (record.alias) resolveHost(key);
  }

  // 建立来源索引，包含原始节点域名、hosts 原域名及其最终目标。
  const owners = new Map();
  const addOwner = (domain, record) => {
    if (!domain) return;
    if (!owners.has(domain)) owners.set(domain, new Set());
    owners.get(domain).add(record);
  };
  for (const record of records) {
    record.servers.forEach(value => addOwner(domainOf(value), record));
    for (const key of Object.keys(record.sourceHosts)) {
      if (domainOf(key)) {
        addOwner(norm(key), record);
        addOwner(resolveHost(key), record);
      }
    }
  }

  const templateNodes = collectServers(output, '自用模板', true);
  const templateRecord = { source: '自用模板', ns: templateNS };
  const templateExtras = new Map();
  const seenSourceServers = new Set(records.flatMap(record => record.servers).map(norm));
  for (const server of templateNodes.servers) {
    const domain = domainOf(server);
    if (!domain || seenSourceServers.has(domain) || resolveHost(domain) === null) continue;
    let candidates = [...(owners.get(domain) || owners.get(resolveHost(domain)) || [])];
    if (has(TEMPLATE_NODE_SOURCES, domain)) {
      const name = TEMPLATE_NODE_SOURCES[domain];
      const owner = name === '$template' ? templateRecord : records.find(record => record.source === name);
      if (!owner) fail(`模板节点 ${domain} 指定了不存在的 DNS 来源。`);
      candidates = [owner];
    }
    if (!candidates.length) {
      // 用户已明确填写的精确策略同样可作为额外模板节点的 DNS 来源。
      const target = resolveHost(domain);
      const explicit = lookupHost(domain) ? normalPolicy.get(target) :
        (proxyPolicy.get(domain) || normalPolicy.get(domain));
      if (explicit && !explicit.values.includes('udp://' + LOCAL_DNS)) {
        candidates = [{ source: '模板显式策略', ns: explicit.values }];
      }
    }
    if (!candidates.length) {
      fail(`模板额外节点 ${domain} 无法确定原始 DNS 来源。请补入该机场完整输入，或在 TEMPLATE_NODE_SOURCES 指定来源；自有节点可填 '$template'。`);
    }
    const signatures = new Set(candidates.map(row => JSON.stringify([...row.ns].sort())));
    if (signatures.size !== 1) fail(`模板节点 ${domain} 对应多个不同 DNS 来源，请在 TEMPLATE_NODE_SOURCES 明确指定。`);
    const owner = candidates[0];
    if (!templateExtras.has(owner)) {
      templateExtras.set(owner, {
        source: '模板补充 / ' + owner.source, ns: owner.ns, sourceHosts: {},
        servers: [], nodeCount: 0,
      });
    }
    templateExtras.get(owner).servers.push(domain);
    templateExtras.get(owner).nodeCount++;
  }
  records.push(...templateExtras.values());

  // normal 模式迁移模板的旧节点策略；本地入口自身不能写进普通策略，以免自转发。
  if (POLICY_MODE === 'normal') {
    for (const [key, row] of proxyPolicy) {
      const local = row.values.some(value => value === 'udp://' + LOCAL_DNS);
      if (local) {
        if (row.values.length !== 1) fail(`模板节点策略 ${key} 混合了本地入口和外部 DNS。`);
        continue;
      }
      if (domainOf(key) && lookupHost(key)?.alias) {
        fail(`节点策略 ${key} 是旧的 hosts 原域名策略，请先从模板删除。`);
      }
      addPolicy(normalPolicy, key, row.values, row.source);
    }
    proxyPolicy.clear();
  }

  for (const record of records) {
    record.unmapped = new Set();
    const addSourcePolicy = (table, domain) => {
      addPolicy(table, domain, record.ns, record.source);
    };
    const addTarget = target => {
      if (!target) return;
      addSourcePolicy(normalPolicy, target);
    };

    // 遍历全部源 hosts，不限于当前节点实际使用到的映射。
    for (const key of Object.keys(record.sourceHosts)) {
      if (hosts.get(norm(key)).alias) addTarget(resolveHost(key));
    }

    for (const server of record.servers) {
      const domain = domainOf(server);
      if (!domain) continue;
      const target = resolveHost(domain);
      if (!target) continue;
      if (lookupHost(domain)) {
        addTarget(target);
        // 防止模板的通配/集合节点策略绕过处理别名的本地 DNS 入口。
        if (POLICY_MODE === 'split' && hasBroadProxyPolicy) {
          addPolicy(proxyPolicy, domain, ['udp://' + LOCAL_DNS], record.source);
        }
        if (POLICY_MODE === 'normal') addSourcePolicy(normalPolicy, domain);
      } else {
        record.unmapped.add(domain);
        addSourcePolicy(POLICY_MODE === 'split' ? proxyPolicy : normalPolicy, domain);
      }
    }

    // 逐域名核对，保证无 hosts 节点完整使用其来源的 nameserver。
    for (const domain of record.unmapped) {
      const row = (POLICY_MODE === 'split' ? proxyPolicy : normalPolicy).get(domain);
      if (!row || row.signature !== JSON.stringify([...record.ns].sort())) {
        fail(`${record.source}：无 hosts 节点 ${domain} 未被正确覆盖。`);
      }
    }
  }

  // split 模式保留原行为：只有模板已有覆盖策略时才需要为别名节点显式固定本地入口。
  // 无 hosts 节点各有一条策略，不按机场、后缀或节点名称折叠。
  for (const [key, row] of proxyPolicy) {
    if (domainOf(key) && lookupHost(key)?.alias &&
        !(row.values.length === 1 && row.values[0] === 'udp://' + LOCAL_DNS)) {
      fail(`节点策略 ${key} 会绕过 hosts 本地入口；请删除模板中的旧机场策略。`);
    }
  }

  // 保留自用策略，但指出没有本轮节点证据的模板条目，避免把历史残留误当作提取结果。
  const visibleDomains = new Set([
    ...records.flatMap(record => record.servers), ...templateNodes.servers,
  ].map(domainOf).filter(Boolean));
  for (const domain of templateProxyDomains) {
    if (!visibleDomains.has(domain)) {
      warnings.add('模板保留了本轮未见的节点策略，请核对基础模板。');
    }
  }

  // 显式域名策略在前，geosite / rule-set 集合策略在后。
  // 保持各类内部的原有顺序，不改变 DNS 地址或 hosts 映射。
  const policyObject = table => {
    const domains = [];
    const collections = [];

    for (const [key, row] of table) {
      const entry = [key, row.values];
      if (/^(?:geosite|rule-set):/i.test(key)) {
        collections.push(entry);
      } else {
        domains.push(entry);
      }
    }

    return Object.fromEntries([...domains, ...collections]);
  };

  output.dns['nameserver-policy'] = policyObject(normalPolicy);
  if (POLICY_MODE === 'split') {
    output.dns['proxy-server-nameserver-policy'] = policyObject(proxyPolicy);
  } else {
    delete output.dns['proxy-server-nameserver-policy'];
  }
  output.hosts = Object.fromEntries(
    [...hosts.values()].map(row => [row.rawKey, row.value])
  );

  // Fake-IP 模式自动排除已知节点域名和 hosts 别名链中的所有精确域名。
  // whitelist / rule 模式直接报错，不强行转换。
  if (output.dns['enhanced-mode'] === 'fake-ip') {
    const mode = output.dns['fake-ip-filter-mode'] ?? 'blacklist';
    if (mode !== 'blacklist') {
      fail('自动添加 Fake-IP 排除名单只支持 blacklist 模式。');
    }

    const existing = output.dns['fake-ip-filter'] ?? [];
    if (!Array.isArray(existing) || existing.some(item =>
      typeof item !== 'string' || !item.trim()
    )) {
      fail('fake-ip-filter 必须是非空字符串组成的数组。');
    }

    const filters = new Set(existing);

    const addDomain = value => {
      const domain = domainOf(value);
      if (domain) filters.add(domain);
    };

    // 收集 hosts 原域名、各级别名及目标域名；IP 自动跳过。
    for (const [host, target] of Object.entries(output.hosts)) {
      addDomain(host);
      addDomain(target);
    }

    // 收集全部机场输入中的节点域名。
    for (const record of records) {
      record.servers.forEach(addDomain);
    }

    // 模板内的额外静态节点也排除 Fake-IP；不修改节点本身。
    for (const node of output.proxies || []) {
      addDomain(node?.server);
    }

    // 只检查模板已内联的 payload，不下载远程 provider。
    for (const provider of Object.values(output['proxy-providers'] || {})) {
      if (Array.isArray(provider?.payload)) {
        provider.payload.forEach(node => addDomain(node?.server));
      }
    }

    output.dns['fake-ip-filter-mode'] = 'blacklist';
    output.dns['fake-ip-filter'] = [...filters];
  }

  input.$content = dump(output);
  try {
    const count = records.slice(0, sourceNames.length).reduce((total, row) => total + row.nodeCount, 0);
    $substore.info(`来源 ${sourceNames.length}；输入节点 ${count}；普通策略 ${normalPolicy.size}；节点策略 ${proxyPolicy.size}；hosts ${hosts.size}。` +
      (warnings.size ? '\n' + [...warnings].join('\n') : ''));
  } catch (_) { /* 成品不依赖日志接口。 */ }
  return input;
}

// 后端以文件快捷脚本重试时也必须等待模板读取，并传播同一校验错误。
if (typeof $files !== 'undefined' || typeof $content !== 'undefined') {
  return operator({ $files, $file, $content, $options });
} else if (typeof $server !== 'undefined') {
  throw new Error('请把脚本放到「文件」中，不要放到节点订阅操作中。');
}

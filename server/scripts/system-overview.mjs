/**
 * The system overview, for `architecture/README.md`: the topology of each
 * region, the capability map and one entity view for each server module, as
 * Mermaid views drawn from the fact model of `system-model.mjs` only.
 * `dependency-graph.mjs` writes and checks the file with the other graphs.
 *
 * Each view must stay readable at one glance: `BUDGET` limits its nodes, its
 * edges and its labels, and a view over the budget fails the run with its
 * name and its counts. Split a view that grows past the budget.
 */

import { label, nodeId } from './lib/mermaid.mjs';

export const SYSTEM_OVERVIEW_FILE = 'architecture/README.md';

export const BUDGET = {
  nodes: 20,
  edges: 25,
  entities: 15,
  lineLength: 32,
  lines: 3
};

const GRID_COLUMNS = 5;

/** The link kinds that are TypeORM relations; each other kind is an id or key column. */
export const RELATIONS = new Set(['ManyToOne', 'OneToOne']);

// --- text helpers -----------------------------------------------------------

/** `count` with the singular or the plural word form. */
export function counted(count, [one, many]) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Joins `items` with commas into lines of at most `BUDGET.lineLength`. */
function wrapList(items) {
  const lines = [];

  for (const [index, item] of items.entries()) {
    const word = index < items.length - 1 ? `${item},` : item;
    const last = lines.at(-1);

    if (last !== undefined && `${last} ${word}`.length <= BUDGET.lineLength) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }

  return lines;
}

// --- the budget -------------------------------------------------------------

/** The labels of a view, each as a list of lines. */
function labelsOf(view) {
  return [
    ...view.nodes.map(({ lines }) => lines),
    ...(view.groups ?? []).map(({ title }) => [title]),
    ...view.edges.filter(({ note }) => note).map(({ note }) => [note])
  ];
}

/** Each way in which `view` is over `BUDGET`; empty when it fits. */
export function budgetFailures(view) {
  const failures = [];
  const { name, type, nodes, edges } = view;
  const drawn = edges.filter(({ layout }) => !layout);

  if (nodes.length > BUDGET.nodes) {
    failures.push(`${name}: ${nodes.length} nodes, at most ${BUDGET.nodes}`);
  }

  if (type === 'er' && nodes.length > BUDGET.entities) {
    failures.push(
      `${name}: ${nodes.length} entities, at most ${BUDGET.entities}`
    );
  }

  if (drawn.length > BUDGET.edges) {
    failures.push(`${name}: ${drawn.length} edges, at most ${BUDGET.edges}`);
  }

  for (const lines of labelsOf(view)) {
    if (lines.length > BUDGET.lines) {
      failures.push(
        `${name}: the label "${lines.join(' / ')}" has ${lines.length} lines, at most ${BUDGET.lines}`
      );
    }

    for (const line of lines.filter((row) => row.length > BUDGET.lineLength)) {
      failures.push(
        `${name}: the label line "${line}" has ${line.length} characters, at most ${BUDGET.lineLength}`
      );
    }
  }

  return failures;
}

// --- rendering --------------------------------------------------------------

// Mermaid wraps a label line at 200 px by default, which breaks a line of
// `BUDGET.lineLength` characters in two.
const FLOWCHART_CONFIG = [
  '---',
  'config:',
  '  flowchart:',
  '    wrappingWidth: 260',
  '---'
];

function flowchartLines(view) {
  const { direction, nodes, groups = [], edges } = view;
  const lines = [...FLOWCHART_CONFIG, `flowchart ${direction}`];
  const childGroups = (parent) =>
    groups.filter((group) => (group.parent ?? null) === parent);
  const childNodes = (parent) =>
    nodes.filter((node) => (node.group ?? null) === parent);
  const emit = (parent, indent) => {
    for (const { id, lines: rows } of childNodes(parent)) {
      lines.push(`${indent}${id}[${label(...rows)}]`);
    }

    for (const { id, title } of childGroups(parent)) {
      lines.push(`${indent}subgraph ${id}[${label(title)}]`);
      emit(id, `${indent}  `);
      lines.push(`${indent}end`);
    }
  };

  emit(null, '  ');

  for (const { from, to, note, thick, layout } of edges) {
    const arrow = layout ? '~~~' : thick ? '==>' : '-->';

    lines.push(
      note
        ? `  ${from} ${arrow}|${label(note)}| ${to}`
        : `  ${from} ${arrow} ${to}`
    );
  }

  const dashedNodes = nodes.filter(({ dashed }) => dashed).map(({ id }) => id);

  if (dashedNodes.length > 0) {
    lines.push(
      '  classDef capability stroke-dasharray: 5 5',
      `  class ${dashedNodes.join(',')} capability`
    );
  }

  for (const { id } of groups.filter(({ dashed }) => dashed)) {
    lines.push(`  style ${id} stroke-dasharray: 5 5`);
  }

  return lines;
}

function erLines({ nodes, edges }) {
  const lines = ['erDiagram'];

  for (const { id, lines: rows } of nodes) {
    lines.push(`  ${id}[${label(...rows)}] {}`);
  }

  for (const { from, to, note, dashed, oneToOne } of edges) {
    const line = dashed ? '..' : '--';
    const many = oneToOne ? '|o' : '}o';

    lines.push(`  ${from} ${many}${line}|| ${to} : ${label(note)}`);
  }

  return lines;
}

function mermaid(view) {
  return [
    '```mermaid',
    ...(view.type === 'er' ? erLines(view) : flowchartLines(view)),
    '```'
  ];
}

/** Invisible links from each node to the node one row below it. */
function gridEdges(nodes) {
  return nodes.slice(GRID_COLUMNS).map(({ id }, index) => ({
    from: nodes[index].id,
    to: id,
    layout: true
  }));
}

// --- views ------------------------------------------------------------------

/** The node count of the API pool of `region`, or its replicas setting. */
export function poolNodes({ deployedNodes }, { replicas }) {
  if (deployedNodes !== null) return `${deployedNodes} nodes deployed`;

  const variable = /^\$\{(\w+):-(\d+)\}$/.exec(replicas);

  return variable
    ? `${variable[1]} nodes, default ${variable[2]}`
    : `${replicas} nodes`;
}

/** The region name with its role and its API subdomain. */
export function regionTitle({ name, home, apiSubdomain }) {
  const notes = [home ? 'home' : null, apiSubdomain].filter(Boolean);

  return notes.length > 0 ? `${name} (${notes.join(', ')})` : name;
}

/** The outside services that no region names, because every region uses them. */
export function sharedIntegrations({ regions, integrations }) {
  const named = new Set(regions.flatMap((region) => region.integrations));

  return integrations.filter(({ name }) => !named.has(name));
}

function topology(model) {
  const { regions, pool, services, replication } = model;
  const { balancer, nodes: poolSize, failover } = pool;
  const [primaryHost, ...failoverHosts] = failover.databaseHosts;
  const mailServices = services
    .filter(({ class: kind }) => kind === 'mail')
    .map(({ name }) => name);
  const shared = sharedIntegrations(model).map(({ title }) => title);
  const nodes = [{ id: 'browser', lines: ['browser'] }];
  const groups = [];
  const edges = [];

  for (const region of regions) {
    const { name, home, integrations, smtpProviderRegions } = region;
    const group = nodeId('region', name);
    const data = nodeId(name, 'data');
    const dashed = region.deployedNodes === null;
    const id = (part) => nodeId(name, part);
    const add = (part, lines, inGroup = group) =>
      nodes.push({ id: id(part), lines, group: inGroup, dashed });

    groups.push(
      { id: group, title: regionTitle(region), dashed },
      { id: data, title: 'Data', parent: group, dashed }
    );
    add('balancer', ['balancer', `${balancer.policy}, port ${balancer.port}`]);
    add('pool', ['API pool', poolNodes(region, poolSize)]);
    add(
      'db',
      [
        'regional database',
        failoverHosts.length > 0
          ? `${primaryHost}, failover ${failoverHosts.join(', ')}`
          : primaryHost
      ],
      data
    );
    add('settings', ['settings database', home ? 'primary' : 'replica'], data);
    add('redis', ['Redis', `sentinel ${failover.redisSentinel.host}`], data);
    edges.push(
      { from: 'browser', to: id('balancer') },
      { from: id('balancer'), to: id('pool') },
      { from: id('pool'), to: data }
    );

    if (mailServices.length > 0) {
      add('mail', [
        `mail relay (${mailServices.join(', ')})`,
        `SMTP provider ${smtpProviderRegions.join(', ')}`
      ]);
      edges.push({ from: id('pool'), to: id('mail') });
    }

    if (integrations.length > 0) {
      add('integrations', ['integrations', ...wrapList(integrations)]);
      edges.push({ from: id('pool'), to: id('integrations') });
    }

    if (shared.length > 0) {
      add('shared', ['used by every region', ...wrapList(shared)]);
      edges.push({ from: id('pool'), to: id('shared') });
    }
  }

  // An edge between the regions, not between their settings databases: a
  // node edge ranks the whole target region below the Data row of the source.
  for (const target of replication.to) {
    edges.push({
      from: nodeId('region', replication.from),
      to: nodeId('region', target),
      note: `settings replication, ${counted(replication.tables.length, ['table', 'tables'])}`,
      thick: true
    });
  }

  return {
    name: 'topology',
    type: 'flowchart',
    direction: 'TB',
    nodes,
    groups,
    edges
  };
}

function modulesView({ serverModules, entities, queues }) {
  const nodes = serverModules.map(({ name: module }) => {
    const count = entities.filter((entity) => entity.module === module).length;

    return {
      id: nodeId('module', module),
      lines:
        count > 0 ? [module, counted(count, ['entity', 'entities'])] : [module]
    };
  });
  const edges = gridEdges(nodes);

  for (const { name, module } of queues) {
    nodes.push({ id: nodeId('queue', name), lines: [`queue ${name}`] });

    if (module !== null) {
      edges.push({ from: nodeId('module', module), to: nodeId('queue', name) });
    }
  }

  return {
    name: 'server modules',
    type: 'flowchart',
    direction: 'TB',
    nodes,
    edges
  };
}

function routesView({ routeFiles }) {
  const nodes = Object.entries(routeFiles).map(([file, count]) => ({
    id: nodeId('routes', file),
    lines: [file, counted(count, ['route', 'routes'])]
  }));

  return {
    name: 'route files',
    type: 'flowchart',
    direction: 'TB',
    nodes,
    edges: gridEdges(nodes)
  };
}

function featuresView({ clientFeatures }) {
  const nodes = clientFeatures.map((feature) => ({
    id: nodeId('feature', feature),
    lines: [feature]
  }));

  return {
    name: 'client features',
    type: 'flowchart',
    direction: 'TB',
    nodes,
    edges: gridEdges(nodes)
  };
}

/** The label of an entity link: its property and the kind of its constraint. */
export function linkNote({ property, via, crossesSources }) {
  if (crossesSources) return `${property} (cross-set)`;

  return via === 'id' || via === 'key' ? `${property} (no FK)` : property;
}

function entityView(module, entities) {
  const byName = new Map(entities.map((entity) => [entity.name, entity]));
  const own = entities.filter((entity) => entity.module === module);
  const nodes = own.map(({ name }) => ({ id: name, lines: [name] }));
  const edges = [];

  for (const entity of own) {
    for (const link of entity.links.filter(({ target }) =>
      byName.has(target)
    )) {
      const target = byName.get(link.target);

      if (
        target.module !== module &&
        !nodes.some(({ id }) => id === target.name)
      ) {
        nodes.push({
          id: target.name,
          lines: [`${target.name} (${target.module})`]
        });
      }

      edges.push({
        from: entity.name,
        to: target.name,
        note: linkNote(link),
        dashed: !RELATIONS.has(link.via),
        oneToOne: link.via === 'OneToOne'
      });
    }
  }

  return { name: `entities of ${module}`, type: 'er', nodes, edges };
}

/** Every view of the overview, in the order of the document. */
export function overviewViews(model) {
  const { serverModules, entities } = model;

  return {
    topology: topology(model),
    capability: [modulesView(model), routesView(model), featuresView(model)],
    entities: serverModules
      .map(({ name }) => name)
      .filter((module) => entities.some((entity) => entity.module === module))
      .map((module) => entityView(module, entities))
  };
}

// --- document ---------------------------------------------------------------

/**
 * The content of `architecture/README.md`. Throws when a view is over
 * `BUDGET`, with each view name and its counts.
 */
export function systemOverviewMarkdown(model) {
  const views = overviewViews(model);
  const failures = [
    views.topology,
    ...views.capability,
    ...views.entities
  ].flatMap(budgetFailures);

  if (failures.length > 0) {
    throw new Error(
      `a view of the system overview is over its readability budget (scripts/system-overview.mjs):\n  ${failures.join('\n  ')}`
    );
  }

  const [modules, routes, features] = views.capability;
  const routeTotal = Object.values(model.routeFiles).reduce(
    (sum, count) => sum + count,
    0
  );
  const parts = [
    '# System overview',
    '',
    'Generated by `npm run graph` (from `server/`) from `system-model.json`. Do not edit this file. CI runs `npm run graph:check` and fails when the file is out of date or when a view is over its readability budget.',
    '',
    'Legend: a solid box is deployed (the region has a row in `.github/deploy-pools.json`); a dashed box is supported by the code and not deployed.',
    '',
    '## Topology',
    '',
    'Each region has its own balancer, API pool and data. The home region writes the settings, and the other regions receive them by replication.',
    '',
    ...mermaid(views.topology),
    '',
    '## Capability map',
    '',
    '### Server modules and queues',
    '',
    ...mermaid(modules),
    '',
    `### API route files (${routeTotal} routes)`,
    '',
    'The routes are counted by contract file of `contracts/routes/`, not by module.',
    '',
    ...mermaid(routes),
    '',
    '### Client features',
    '',
    ...mermaid(features),
    '',
    '## Entities',
    '',
    'One view for each server module. An entity of another module has its module name in parentheses. A solid line is a TypeORM relation; a dotted line is an id column. `(no FK)` marks a column with no foreign key constraint, and `(cross-set)` marks a link between the settings and the regional data sources, which has no constraint. Links to provider objects and polymorphic links are not drawn.'
  ];

  for (const view of views.entities) {
    parts.push(
      '',
      `### ${view.name.replace('entities of ', '')}`,
      '',
      ...mermaid(view)
    );
  }

  parts.push(
    '',
    '## More detail',
    '',
    '- [dependency-graph.md](dependency-graph.md): the imports of the workspaces and of their modules.',
    '- [docker-graph.md](docker-graph.md): the containers, the image build and the delivery.',
    '- [system-model.json](system-model.json): every fact that this page draws.',
    '- [likec4/](likec4/): the same model as a LikeC4 model. `npm run graph:site` (from `server/`) builds from it an interactive site into `architecture/site/`, with a view for the landscape, the containers, the job queues, all regions, each region and each server module. The published site: <https://tauinbox.github.io/client-server-starter-app/architecture/>, a section of the documentation site.'
  );

  return `${parts.join('\n')}\n`;
}

// --- self-test --------------------------------------------------------------

/** A small model with a deployed region and a capability region. */
export function fixtureModel() {
  const region = (name, home, deployedNodes) => ({
    name,
    home,
    apiSubdomain: home ? null : `${name}-api`,
    integrations: ['pay'],
    smtpProviderRegions: [name],
    deployedNodes
  });

  return {
    regions: [region('alpha', true, 2), region('beta', false, null)],
    pool: {
      balancer: { policy: 'round_robin', port: 3000 },
      nodes: { replicas: '${SERVER_NODES:-1}' },
      failover: {
        databaseHosts: ['db', 'db-replica'],
        redisSentinel: { host: 'sentinel', master: 'main' }
      }
    },
    services: [{ name: 'mail', class: 'mail', dependsOn: [] }],
    integrations: [
      { name: 'pay', title: 'Pay', role: 'Payments' },
      { name: 'BREACH_URL', title: 'Breach', role: 'Breached passwords' }
    ],
    replication: { from: 'alpha', to: ['beta'], tables: ['roles'] },
    entities: [
      { name: 'Action', module: 'auth', links: [] },
      { name: 'Role', module: 'auth', links: [] },
      {
        name: 'UserRole',
        module: 'users',
        links: [
          {
            property: 'roleId',
            via: 'id',
            target: 'Role',
            crossesSources: true
          },
          {
            property: 'providerId',
            via: 'id',
            target: 'external:provider',
            crossesSources: false
          }
        ]
      }
    ],
    queues: [{ name: 'mail', module: 'users' }],
    routeFiles: { auth: 3 },
    serverModules: ['auth', 'users'].map((name) => ({
      name,
      role: `role of ${name}`,
      dependsOn: [],
      parts: []
    })),
    clientFeatures: ['auth']
  };
}

export function systemOverviewSelfTest() {
  const failures = [];
  const expect = (input, ok, detail) => {
    if (!ok) failures.push({ input, detail });
  };

  try {
    selfTestCases(expect);
  } catch (error) {
    failures.push({ input: 'a case threw', detail: error.message });
  }

  return failures;
}

function selfTestCases(expect) {
  const flat = (count) => ({
    name: 'probe',
    type: 'flowchart',
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `n${i}`,
      lines: ['x']
    })),
    edges: []
  });
  const wide = budgetFailures(flat(21));

  expect(
    'a view of 21 nodes',
    wide.some((f) => f.includes('21 nodes')),
    wide
  );
  expect('a view of 20 nodes', budgetFailures(flat(20)).length === 0, flat(20));

  const edgesView = {
    ...flat(2),
    edges: Array.from({ length: 26 }, () => ({ from: 'n0', to: 'n1' }))
  };
  const many = budgetFailures(edgesView);

  expect(
    'a view of 26 edges',
    many.some((f) => f.includes('26 edges')),
    many
  );
  expect(
    'layout links are no edges',
    budgetFailures({
      ...edgesView,
      edges: edgesView.edges.map((edge) => ({ ...edge, layout: true }))
    }).length === 0,
    edgesView
  );

  const er = budgetFailures({ ...flat(16), type: 'er' });

  expect(
    'an entity view of 16',
    er.some((f) => f.includes('16 entities')),
    er
  );

  const long = budgetFailures({
    ...flat(1),
    nodes: [{ id: 'n0', lines: ['x'.repeat(33)] }]
  });

  expect(
    'a label of 33 characters',
    long.some((f) => f.includes('33 characters')),
    long
  );

  const tall = budgetFailures({
    ...flat(1),
    nodes: [{ id: 'n0', lines: ['a', 'b', 'c', 'd'] }]
  });

  expect(
    'a label of 4 lines',
    tall.some((f) => f.includes('4 lines')),
    tall
  );

  const model = fixtureModel();
  const markdown = systemOverviewMarkdown(model);

  expect(
    'the region with no pool row is dashed, the deployed one is not',
    markdown.includes('style region_beta stroke-dasharray') &&
      !markdown.includes('style region_alpha stroke-dasharray') &&
      /class [^\n]*beta_pool[^\n]* capability/.test(markdown) &&
      !/class [^\n]*alpha_pool/.test(markdown),
    markdown
  );
  expect(
    'a count of one and of many takes the right word form',
    markdown.includes('auth<br/>2 entities"') &&
      markdown.includes('users<br/>1 entity"') &&
      markdown.includes('auth<br/>3 routes"'),
    markdown
  );
  expect(
    'a deployed pool shows its nodes, the other one the replicas setting',
    markdown.includes('2 nodes deployed') &&
      markdown.includes('SERVER_NODES nodes, default 1'),
    markdown
  );
  expect(
    'a service that no region names is in each region',
    ['alpha', 'beta'].every(
      (name) =>
        markdown.includes(
          `${name}_shared["used by every region<br/>Breach"]`
        ) && markdown.includes(`${name}_pool --> ${name}_shared`)
    ),
    markdown
  );
  expect(
    'a cross-set link to a stub of another module; no external link',
    markdown.includes('Role["Role (auth)"]') &&
      markdown.includes('UserRole }o..|| Role : "roleId (cross-set)"') &&
      !markdown.includes('providerId'),
    markdown
  );
  expect(
    'settings replication from the home region to each other region',
    markdown.includes(
      'region_alpha ==>|"settings replication, 1 table"| region_beta'
    ),
    markdown
  );

  const over = {
    ...model,
    clientFeatures: Array.from({ length: 21 }, (_, i) => `f${i}`)
  };
  let refusal = null;

  try {
    systemOverviewMarkdown(over);
  } catch (error) {
    refusal = error.message;
  }

  expect(
    'a view over the budget fails the document',
    refusal?.includes('client features: 21 nodes'),
    refusal
  );
}

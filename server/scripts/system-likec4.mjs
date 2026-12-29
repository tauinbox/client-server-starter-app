/**
 * The LikeC4 model of the system, for `architecture/likec4/system.c4`: the
 * same fact model as the Mermaid overview of `system-overview.mjs`, drawn as
 * views that open one into the other: the landscape, the containers, the
 * server and its modules, the job queues, all regions, and each region with
 * its pool.
 * `dependency-graph.mjs` writes and checks the file with the other graphs;
 * `npm run graph:validate` validates it and `npm run graph:site` builds the
 * interactive site from it.
 */

import { nodeId as id } from './lib/mermaid.mjs';
import {
  counted,
  fixtureModel,
  linkNote,
  poolNodes,
  regionTitle,
  RELATIONS,
  sharedIntegrations
} from './system-overview.mjs';

export const SYSTEM_LIKEC4_FILE = 'architecture/likec4/system.c4';

const ROOT = 'app';
const ENVIRONMENT = 'prod';
const SERVICE_KINDS = { data: 'database' };
/** The modules that most modules use: the server view leaves them out. */
const SHARED_MODULES = ['audit', 'core'];

// A deployment rule cannot select by tag and a node style does not reach its
// children; only the first style block applies, so one block holds each style.
const CAPABILITY_STYLE = ['color muted', 'border dashed', 'opacity 40%'];

// --- text helpers -----------------------------------------------------------

/** A single-quoted LikeC4 string. */
function quote(value) {
  return `'${String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll("'", String.raw`\'`)}'`;
}

/** `head` with `body` indented in braces, or `head` alone for no body. */
function block(head, body) {
  if (body.length === 0) return [head];

  return [`${head} {`, ...body.map((line) => `  ${line}`), '}'];
}

/** The file behind an element: the details panel shows it, the card does not. */
function sourceLine(source) {
  return `metadata { source ${quote(source)} }`;
}

function styleLines(properties) {
  return properties.length > 0 ? [`style { ${properties.join('; ')} }`] : [];
}

// --- the logical model ------------------------------------------------------

function required(services, name) {
  if (!services.some((row) => row.name === name)) {
    throw new Error(`the model has no service "${name}" (system-model.json)`);
  }
}

function entityLines(entities) {
  return entities.flatMap(({ name, table, source }) =>
    block(`${id(name)} = entity ${quote(name)}`, [
      `description ${quote(`table ${table}, ${source} data source`)}`
    ])
  );
}

/** The part of `module` whose folder holds `entity`; undefined for none. */
function partOf({ parts }, { module, file }) {
  return parts.find(({ name }) =>
    file.startsWith(`server/src/modules/${module}/${name}/`)
  );
}

function moduleLines(module, entities) {
  const { name, role, parts } = module;
  const own = entities.filter((entity) => entity.module === name);

  return block(`${id(name)} = module ${quote(name)}`, [
    `description ${quote(role)}`,
    ...parts.flatMap((part) =>
      block(`${id(part.name)} = part ${quote(part.name)}`, [
        `description ${quote(part.role)}`
      ])
    ),
    // Beside its part, not in it: LikeC4 draws no line to an element that shows
    // a child.
    ...entityLines(own)
  ]);
}

function serviceLines(service, model) {
  const { name, class: kind, title, role } = service;
  const { serverModules, entities, queues } = model;
  const body = [
    `description ${quote(role)}`,
    sourceLine(`compose service ${name}`)
  ];

  if (name === 'server') {
    body.push(
      ...serverModules.flatMap((module) => moduleLines(module, entities))
    );
  }

  if (name === 'redis') {
    for (const queue of queues) {
      body.push(
        `${id('queue', queue.name)} = queue ${quote(`queue ${queue.name}`)}`
      );
    }
  }

  return block(
    `${id(name)} = ${SERVICE_KINDS[kind] ?? 'container'} ${quote(title)}`,
    body
  );
}

/** The element of a module (`core`) or of a part (`core/health`). */
function modulePath(name) {
  return [ROOT, 'server', ...name.split('/').map((step) => id(step))].join('.');
}

function entityPath({ entities }, name) {
  const { module } = entities.find((row) => row.name === name);

  return `${modulePath(module)}.${id(name)}`;
}

/** Each entity that a part of a module holds, with the name of that part. */
function partEntities({ entities, serverModules }) {
  return serverModules.flatMap((module) =>
    entities.flatMap((entity) => {
      const part = entity.module === module.name && partOf(module, entity);

      return part
        ? [{ part: `${module.name}/${part.name}`, entity: entity.name }]
        : [];
    })
  );
}

/** Each module and each part with the modules and the parts that it uses. */
function moduleUses(serverModules) {
  return serverModules.flatMap(({ name, dependsOn, parts }) => [
    { name, dependsOn },
    ...parts.map((part) => ({
      name: `${name}/${part.name}`,
      dependsOn: part.dependsOn
    }))
  ]);
}

/** The names of the elements with a line to or from them. */
function connectedNames(model) {
  return new Set([
    ...moduleUses(model.serverModules).flatMap(({ name, dependsOn }) =>
      dependsOn.length > 0 ? [name, ...dependsOn] : []
    ),
    ...partEntities(model).map(({ part }) => part)
  ]);
}

function relationLines(model) {
  const { services, calls, integrations, entities, queues, serverModules } =
    model;
  const lines = [
    `user -> ${ROOT}.balancer ${quote('HTTPS')}`,
    ...calls.map(
      ({ from, to, label }) =>
        `${ROOT}.${id(from)} -> ${ROOT}.${id(to)} ${quote(label)}`
    ),
    ...integrations.map(({ name }) => `${ROOT}.server -> ${id(name)}`)
  ];

  if (services.some(({ name }) => name === 'mail')) {
    lines.push(`${ROOT}.mail -> smtp ${quote('SMTP')}`);
  }

  for (const { name, module } of queues.filter((queue) => queue.module)) {
    lines.push(
      `${modulePath(module)} -> ${ROOT}.redis.${id('queue', name)} ${quote('jobs')}`
    );
  }

  for (const { name, dependsOn } of moduleUses(serverModules)) {
    for (const target of dependsOn) {
      lines.push(`${modulePath(name)} -[uses]-> ${modulePath(target)}`);
    }
  }

  for (const { part, entity } of partEntities(model)) {
    lines.push(
      `${modulePath(part)} -> ${entityPath(model, entity)} ${quote('table')}`
    );
  }

  const names = new Set(entities.map(({ name }) => name));

  for (const entity of entities) {
    for (const link of entity.links.filter(({ target }) => names.has(target))) {
      const arrow = RELATIONS.has(link.via)
        ? '-[relation]->'
        : '-[reference]->';

      lines.push(
        `${entityPath(model, entity.name)} ${arrow} ${entityPath(model, link.target)} ${quote(linkNote(link))}`
      );
    }
  }

  return lines;
}

function modelLines(model) {
  const { pool, services, integrations } = model;
  const { file, policy, port } = pool.balancer;

  required(services, 'client');
  required(services, 'redis');
  required(services, 'server');

  const system = [
    `description ${quote('The web client, the API server and their services')}`,
    ...block(`balancer = container ${quote('Balancer')}`, [
      `description ${quote('Gets each request and sends it to the web client or to a node of the API server')}`,
      sourceLine(`${file}, ${policy}, port ${port}`)
    ]),
    ...services.flatMap((service) => serviceLines(service, model))
  ];

  return block('model', [
    ...block(`user = actor ${quote('Browser')}`, [
      `description ${quote('A person who uses the application')}`
    ]),
    ...integrations.flatMap(({ name, title, role }) =>
      block(`${id(name)} = external ${quote(title)}`, [
        `description ${quote(role)}`
      ])
    ),
    ...block(`smtp = external ${quote('Mail servers')}`, [
      `description ${quote('The mail servers of the recipients')}`
    ]),
    ...block(`${ROOT} = system ${quote('Application')}`, system),
    ...relationLines(model)
  ]);
}

// --- the deployment model ---------------------------------------------------

function regionLines(region, model) {
  const { pool, services, replication } = model;
  const { name, home, integrations, smtpProviderRegions } = region;
  const capability = region.deployedNodes === null;
  const muted = capability ? CAPABILITY_STYLE : [];
  const style = styleLines(muted);
  const instance = (head, { description, stack = false } = {}) =>
    block(head, [
      ...(description ? [`description ${quote(description)}`] : []),
      ...styleLines([...(stack ? ['multiple true'] : []), ...muted])
    ]);
  const has = (service) => services.some((row) => row.name === service);
  const dataServices = services.filter(({ class: kind }) => kind === 'data');
  const body = [
    `description ${quote(capability ? 'supported by the code, not deployed' : 'deployed')}`,
    ...style,
    ...instance(`balancer = instanceOf ${ROOT}.balancer`),
    ...block(
      `pool pool ${quote(`API pool, ${poolNodes(region, pool.nodes)}`)}`,
      [
        ...style,
        ...instance(`server = instanceOf ${ROOT}.server`, { stack: true })
      ]
    ),
    ...block(`zone data ${quote('Data')}`, [
      ...style,
      ...dataServices.flatMap(({ name: service }) =>
        instance(`${id(service)} = instanceOf ${ROOT}.${id(service)}`, {
          description:
            service === 'db'
              ? `regional database; settings database ${home ? 'primary' : 'replica'}`
              : undefined
        })
      )
    ])
  ];

  if (has('mail')) {
    body.push(
      ...instance(`mail = instanceOf ${ROOT}.mail`),
      ...instance(`smtp = instanceOf smtp`, {
        description: `The mail leaves from the region ${smtpProviderRegions.join(', ')}`
      })
    );
  }

  const shared = sharedIntegrations(model).map((row) => row.name);

  for (const integration of [...integrations, ...shared]) {
    body.push(
      ...instance(`${id(integration)} = instanceOf ${id(integration)}`)
    );
  }

  const tables = counted(replication.tables.length, ['table', 'tables']);

  return {
    lines: block(`region ${id(name)} ${quote(regionTitle(region))}`, body),
    replication:
      replication.to.includes(name) && has('db')
        ? `${id(replication.from)}.data.db -> ${id(name)}.data.db ${quote(`settings replication, ${tables}`)}`
        : null
  };
}

function deploymentLines(model) {
  const regions = model.regions.map((region) => regionLines(region, model));

  return block(
    'deployment',
    block(`environment ${ENVIRONMENT} ${quote('production')}`, [
      'browser = instanceOf user',
      ...regions.flatMap(({ lines }) => lines),
      ...regions.map(({ replication }) => replication).filter(Boolean)
    ])
  );
}

// --- views ------------------------------------------------------------------

function view(head, { title, description }, rules) {
  return block(head, [
    `title ${quote(title)}`,
    `description ${quote(description)}`,
    ...rules
  ]);
}

// The start page sorts the views by title and ignores the `order` property,
// so a number puts the overviews first.
function viewLines(model) {
  const { regions, serverModules, queues } = model;
  const connected = connectedNames(model);
  const regionView = (name) => id('region', name);
  const queueModules = new Set(
    queues.filter(({ module }) => module).map(({ module }) => module)
  );

  return block('views', [
    ...view(
      'view index',
      {
        title: '1. Landscape',
        description:
          'Start here: who uses the application, and the outside services that it calls. Click the application to open its containers.'
      },
      ['include *']
    ),
    ...view(
      `view containers of ${ROOT}`,
      {
        title: '2. Containers',
        description:
          'The services of the application. An arrow goes from the caller to the service that it calls. The landscape shows the outside services.'
      },
      ['include *', 'exclude element.kind = external']
    ),
    ...view(
      `view server of ${ROOT}.server`,
      {
        title: '3. Server modules',
        description:
          'The modules of the API server. A solid line goes from a module to a module that it uses, a dashed line goes to Redis for its job queue. Most modules use "core" and "audit", so this view leaves them out. Click a module to open its own view.'
      },
      [
        'include *',
        `exclude ${SHARED_MODULES.map(modulePath).join(', ')}`,
        'exclude * -> * where kind is relation or kind is reference'
      ]
    ),
    ...view(
      `view queues of ${ROOT}.redis`,
      {
        title: 'Job queues',
        description:
          'The job queues in Redis. A line goes from the server module that adds and runs the jobs.'
      },
      [
        'include *',
        ...[...queueModules].map((module) => `include ${modulePath(module)}`)
      ]
    ),
    ...serverModules.flatMap(({ name, role, parts }) =>
      view(
        `view ${id('module', name)} of ${modulePath(name)}`,
        { title: `Module ${name}`, description: `${role}.` },
        // With its neighbours, a module with parts is too wide to read.
        parts.length > 0
          ? [`include ${modulePath(name)}, ${modulePath(name)}.*`]
          : ['include *']
      )
    ),
    ...serverModules.flatMap((module) =>
      module.parts
        .filter(({ name }) => connected.has(`${module.name}/${name}`))
        .flatMap(({ name, role }) =>
          view(
            `view ${id('module', module.name, name)} of ${modulePath(`${module.name}/${name}`)}`,
            {
              title: `Module ${module.name}: ${name}`,
              description: `${role}.`
            },
            ['include *']
          )
        )
    ),
    ...view(
      'deployment view regions',
      {
        title: '4. Regions',
        description:
          'Each data region has its own servers and data. The home region sends its settings to the other regions. A dashed, pale region is supported by the code and not deployed. Click a region to open it.'
      },
      [
        `include ${ENVIRONMENT}.browser`,
        ...regions.map(
          ({ name }) =>
            `include ${ENVIRONMENT}.${id(name)} with { navigateTo ${regionView(name)} }`
        )
      ]
    ),
    ...regions.flatMap(({ name, deployedNodes }) =>
      view(
        `deployment view ${regionView(name)}`,
        {
          title: `Region ${name}`,
          description: `The balancer, the API servers, the data and the outside services of the region ${name}${deployedNodes === null ? ', which is supported by the code and not deployed' : ''}.`
        },
        [
          `include ${ENVIRONMENT}.browser`,
          `include ${ENVIRONMENT}.${id(name)}.**`
        ]
      )
    )
  ]);
}

// --- document ---------------------------------------------------------------

const SPECIFICATION = block('specification', [
  'element actor { style { shape person } }',
  'element system',
  'element external { style { color gray } }',
  'element container',
  'element database { style { shape storage } }',
  'element queue { style { shape queue } }',
  'element module { style { color sky } }',
  'element part { style { color sky } }',
  'element entity { style { color slate } }',
  'relationship relation { line solid }',
  'relationship reference { line dashed }',
  'relationship uses { line solid }',
  'deploymentNode environment',
  'deploymentNode region',
  'deploymentNode pool',
  'deploymentNode zone'
]);

/** The content of `architecture/likec4/system.c4`. */
export function systemLikeC4(model) {
  return `${[
    '// Generated by `npm run graph` (from `server/`) from architecture/system-model.json.',
    '// Do not edit this file. CI runs `npm run graph:check` and `npm run graph:validate`.',
    '',
    ...SPECIFICATION,
    '',
    ...modelLines(model),
    '',
    ...deploymentLines(model),
    '',
    ...viewLines(model)
  ].join('\n')}\n`;
}

// --- self-test --------------------------------------------------------------

/**
 * The fixture of the overview, with the services that the writer needs, a
 * TypeORM relation, a quote in a description, a module with no entity, and a
 * module with parts: one uses another, one holds an entity, one has no line.
 */
export function likeC4FixtureModel() {
  const model = fixtureModel();
  const relation = {
    property: 'action',
    via: 'ManyToOne',
    target: 'Action',
    crossesSources: false
  };

  return {
    ...model,
    pool: {
      ...model.pool,
      balancer: { ...model.pool.balancer, file: "the cell's file" }
    },
    services: [
      { name: 'client', class: 'app' },
      { name: 'db', class: 'data' },
      { name: 'mail', class: 'mail' },
      { name: 'redis', class: 'data' },
      { name: 'server', class: 'app' }
    ].map((service) => ({
      ...service,
      title: `the ${service.name}`,
      role: `role of ${service.name}`
    })),
    calls: [
      { from: 'balancer', to: 'client', label: 'pages' },
      { from: 'balancer', to: 'server', label: 'API' },
      { from: 'server', to: 'db', label: 'SQL' }
    ],
    entities: [
      ...model.entities,
      { name: 'Entry', module: 'core', folder: 'registry', links: [] }
    ].map(({ folder = 'entities', ...entity }) => ({
      table: entity.name.toLowerCase(),
      source: 'settings',
      file: `server/src/modules/${entity.module}/${folder}/${entity.name}.ts`,
      ...entity,
      links: entity.name === 'Role' ? [relation] : entity.links
    })),
    serverModules: [
      ...model.serverModules,
      { name: 'audit', role: 'role of audit', dependsOn: [], parts: [] },
      {
        name: 'core',
        role: 'role of core',
        dependsOn: ['auth'],
        parts: [
          { name: 'filters', role: 'role of filters', dependsOn: [] },
          {
            name: 'health-check',
            role: 'role of health',
            dependsOn: ['core/region', 'auth']
          },
          { name: 'region', role: 'role of region', dependsOn: [] },
          { name: 'registry', role: 'role of registry', dependsOn: [] }
        ]
      },
      {
        name: 'limits',
        role: 'role of limits',
        dependsOn: ['auth', 'core/health-check'],
        parts: []
      }
    ]
  };
}

export function systemLikeC4SelfTest() {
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

function regionBlock(text, name) {
  const start = text.indexOf(`    region ${name} `);
  const end = text.indexOf('\n    }\n', start);

  return start === -1 ? '' : text.slice(start, end);
}

/** The lines of each node and instance of `part`, from its head to the next. */
function segments(part) {
  return part.split('\n').reduce((list, line) => {
    if (/= instanceOf |^\s*(region|pool|zone) /.test(line)) list.push([]);

    list.at(-1)?.push(line);

    return list;
  }, []);
}

function selfTestCases(expect) {
  const text = systemLikeC4(likeC4FixtureModel());
  const alpha = regionBlock(text, 'alpha');
  const beta = regionBlock(text, 'beta');
  const styled = (part) =>
    segments(part).every((lines) => {
      const styles = lines.filter((line) => line.trim().startsWith('style {'));

      return (
        styles.length === 1 && styles[0].includes(CAPABILITY_STYLE.join('; '))
      );
    });

  expect('the fixture has both regions', alpha && beta, text);
  expect(
    'a capability region styles the region, each node and each instance, in one style block',
    styled(beta),
    beta
  );
  expect(
    'a deployed region has no capability style',
    !alpha.includes(CAPABILITY_STYLE[0]),
    alpha
  );
  expect(
    'a pool holds one server instance drawn as a stack',
    [alpha, beta].every(
      (part) =>
        part.match(/= instanceOf app\.server/g)?.length === 1 &&
        part.includes('style { multiple true')
    ),
    text
  );
  expect(
    'the pool title carries the node count',
    alpha.includes("pool pool 'API pool, 2 nodes deployed'") &&
      beta.includes("pool pool 'API pool, SERVER_NODES nodes, default 1'"),
    text
  );
  expect(
    'settings replication from the home database to each other region',
    text.includes(
      "alpha.data.db -> beta.data.db 'settings replication, 1 table'"
    ),
    text
  );
  expect(
    'a service that no region names is in the landscape and once in each region',
    text.includes("\n  BREACH_URL = external 'Breach' {") &&
      text.includes('app.server -> BREACH_URL\n') &&
      [alpha, beta].every(
        (part) => part.match(/= instanceOf BREACH_URL\b/g)?.length === 1
      ),
    text
  );
  expect(
    'a cross-set id link is a dashed reference; no external link',
    text.includes(
      "app.server.users.UserRole -[reference]-> app.server.auth.Role 'roleId (cross-set)'"
    ) && !text.includes('providerId'),
    text
  );
  expect(
    'a TypeORM relation is a solid relation',
    text.includes(
      "app.server.auth.Role -[relation]-> app.server.auth.Action 'action'"
    ),
    text
  );
  expect(
    'a quote in a text is escaped',
    text.includes(String.raw`source 'the cell\'s file, round_robin`),
    text
  );
  expect(
    'the browser reaches the client through the balancer',
    text.includes('user -> app.balancer ') &&
      text.includes("app.balancer -> app.client 'pages'") &&
      !text.includes('user -> app.client'),
    text
  );
  expect(
    'redis has a view with the module of its queue',
    /view queues of app\.redis \{[^}]*include app\.server\.users\n/.test(text),
    text
  );

  const undescribed = text
    .split(/^ {2}(?=(?:deployment )?view )/m)
    .slice(1)
    .filter((part) => !/\n {4}description '.+'\n/.test(part));

  expect('each view has a description', undescribed.length === 0, undescribed);
  expect(
    'a module with no entity has a line to the module that it uses',
    text.includes('app.server.limits -[uses]-> app.server.auth\n'),
    text
  );
  expect(
    'the entity of a part stands beside the part, with a line from the part',
    /registry = part 'registry' \{\n\s+description 'role of registry'\n\s+\}\n\s+Entry = entity/.test(
      text
    ) &&
      text.includes(
        "app.server.core.registry -> app.server.core.Entry 'table'\n"
      ),
    text
  );
  expect(
    'the view of a module with parts shows only what the module holds',
    /view module_core of [^}]*\n {4}include app\.server\.core, app\.server\.core\.\*\n {2}\}/.test(
      text
    ),
    text
  );
  expect(
    'a part has a line to and from a part and a module',
    [
      'core.health_check -[uses]-> app.server.core.region',
      'core.health_check -[uses]-> app.server.auth',
      'limits -[uses]-> app.server.core.health_check'
    ].every((line) => text.includes(`app.server.${line}\n`)),
    text
  );

  const partViews = [
    ...text.matchAll(
      /view module_core_(\w+) of app\.server\.core\.(\w+) \{[^}]*\n {4}include \*\n/g
    )
  ].map(([, name, element]) => `${name}=${element}`);

  expect(
    'a part that uses, is used or holds an entity has a view, a part with no line has not',
    partViews.join() ===
      'health_check=health_check,region=region,registry=registry' &&
      !text.includes('view module_core_filters'),
    partViews
  );

  let refusal = null;

  try {
    systemLikeC4({ ...likeC4FixtureModel(), services: [] });
  } catch (error) {
    refusal = error.message;
  }

  expect(
    'a model with no client service fails',
    refusal?.includes('no service "client"'),
    refusal
  );
}

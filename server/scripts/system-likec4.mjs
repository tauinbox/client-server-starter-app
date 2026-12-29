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
  RELATIONS
} from './system-overview.mjs';

export const SYSTEM_LIKEC4_FILE = 'architecture/likec4/system.c4';

const ROOT = 'app';
const ENVIRONMENT = 'prod';
const SERVICE_KINDS = { data: 'database' };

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

function entityLines(module, entities) {
  return entities
    .filter((entity) => entity.module === module)
    .flatMap(({ name, table, source }) =>
      block(`${id(name)} = entity ${quote(name)}`, [
        `description ${quote(`table ${table}, ${source} data source`)}`
      ])
    );
}

function serviceLines(service, model) {
  const { name, class: kind, title, role } = service;
  const { serverModules, entities, queues } = model;
  const body = [
    `description ${quote(role)}`,
    sourceLine(`docker-compose.yml, service ${name}`)
  ];

  if (name === 'server') {
    for (const module of serverModules) {
      body.push(
        ...block(
          `${id(module)} = module ${quote(module)}`,
          entityLines(module, entities)
        )
      );
    }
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

function entityPath(entities, name) {
  const { module } = entities.find((entity) => entity.name === name);

  return `${ROOT}.server.${id(module)}.${id(name)}`;
}

function relationLines(model) {
  const { services, calls, integrations, entities, queues } = model;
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
      `${ROOT}.server.${id(module)} -> ${ROOT}.redis.${id('queue', name)} ${quote('jobs')}`
    );
  }

  const names = new Set(entities.map(({ name }) => name));

  for (const entity of entities) {
    for (const link of entity.links.filter(({ target }) => names.has(target))) {
      const arrow = RELATIONS.has(link.via)
        ? '-[relation]->'
        : '-[reference]->';

      lines.push(
        `${entityPath(entities, entity.name)} ${arrow} ${entityPath(entities, link.target)} ${quote(linkNote(link))}`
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

  for (const integration of integrations) {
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
    ...(description ? [`description ${quote(description)}`] : []),
    ...rules
  ]);
}

// The start page sorts the views by title and ignores the `order` property,
// so a number puts the overviews first.
function viewLines({ regions, serverModules, queues }) {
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
          'The modules of the API server and the links between their tables. A solid line is a relation in the code, a dashed line is a column that holds an id, or jobs for a queue. "cross-set" marks a link between the settings and the regional data.'
      },
      ['include *']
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
        ...[...queueModules].map(
          (module) => `include ${ROOT}.server.${id(module)}`
        )
      ]
    ),
    ...serverModules.flatMap((module) =>
      view(
        `view ${id('module', module)} of ${ROOT}.server.${id(module)}`,
        { title: `Module ${module}` },
        ['include *']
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
  'element entity { style { color slate } }',
  'relationship relation { line solid }',
  'relationship reference { line dashed }',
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
 * TypeORM relation, and a quote in a description.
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
    integrations: [{ name: 'pay', title: 'Pay', role: 'Payments' }],
    entities: model.entities.map((entity) => ({
      table: entity.name.toLowerCase(),
      source: 'settings',
      ...entity,
      links: entity.name === 'Role' ? [relation] : entity.links
    }))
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
    .filter((part) => !/^view module_/.test(part))
    .filter((part) => !/\n {4}description '.+'\n/.test(part));

  expect(
    'each overview and region view has a description',
    undescribed.length === 0,
    undescribed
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

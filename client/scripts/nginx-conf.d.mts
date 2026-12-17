/** A directive or a block of an nginx config, as `parse` returns it. */
export type NginxNode = {
  name: string;
  args: string[];
  children?: NginxNode[];
};

export function parse(text: string): NginxNode[];

export function walk(nodes: NginxNode[]): Generator<NginxNode>;

export function unquote(arg: string): string;

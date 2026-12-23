// A desktop bootstrap host encodes the user's exposure setting, just like an explicit CLI host.
export function allowsConnectDirectListener(host: string | undefined, lan: boolean | undefined) {
  return host === undefined && lan === true;
}

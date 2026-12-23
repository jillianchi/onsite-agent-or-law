import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WatchError } from './watch-store';
const exec = promisify(execFile);

export async function runLinkCli(args: string[]): Promise<any> {
  try {
    const { stdout } = await exec(process.env.LINK_CLI_PATH || 'link-cli', [...args, '--format', 'json'], {
      timeout: 60000, maxBuffer: 1024 * 1024,
    });
    const parsed = JSON.parse(stdout), body = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!body || body.error) throw new Error();
    return body;
  } catch {
    // Child errors can contain credentials; expose only this safe message.
    throw new WatchError('Link could not complete this step. Check the local Link login and retry.', 502);
  }
}

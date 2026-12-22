// DNS lookups, through Cloudflare's resolver over HTTPS (developers.cloudflare.com/1.1.1.1/encryption/dns-over-https).

const TXT = 16;
const NO_ERROR = 0;
const NO_SUCH_NAME = 3;

/** The TXT records at a name, each with its quoted parts joined; none when the name does not exist. Throws when DNS
 *  gave no answer. */
export async function lookupTxt(name: string): Promise<string[]> {
  const response = await fetch(
    `https://cloudflare-dns.com/dns-query?type=TXT&name=${encodeURIComponent(name)}`,
    { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(10_000) },
  );
  if (!response.ok) throw new Error(`DNS lookup answered ${response.status}`);
  const { Status, Answer = [] } = await response.json<{
    Status: number;
    Answer?: { type: number; data: string }[];
  }>();
  if (Status !== NO_ERROR && Status !== NO_SUCH_NAME) {
    throw new Error(`DNS lookup failed with code ${Status}`);
  }
  return Answer.filter((record) => record.type === TXT).map((record) =>
    record.data.replace(/"\s+"/g, "").replaceAll('"', ""),
  );
}

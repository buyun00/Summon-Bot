import { inflateSync } from 'node:zlib';

// Only the product's synthetic standalone startup canary. Never accept a normal chat,
// a tool request or a bare image as proof that the chat script has run.
export function visionReply(payload) {
  const messages = payload?.messages;
  if (messages?.length !== 2 || payload.tools?.length || payload.stream !== true) return null;
  const [system, user] = messages;
  const prompt = typeof system.content === 'string' ? system.content :
    system.content?.length === 1 && system.content[0].type === 'text' ? system.content[0].text : null;
  if (!['system', 'developer'].includes(system.role) ||
      prompt !== 'You are a vision capability probe. Inspect the attached 2x2 grid image and answer strictly in the requested format.' ||
      user.role !== 'user' || !Array.isArray(user.content) || user.content.length !== 2 ||
      user.content.find(p => p.type === 'text')?.text !==
        'This image is a 2x2 grid of 4 solid colored squares (top_left, top_right, bottom_left, bottom_right), each using a distinct color from: red, blue, green, yellow, black. Reply ONLY with: top_left=<color> top_right=<color> bottom_left=<color> bottom_right=<color>') return null;
  const url = user.content.find(p => p.type === 'image_url')?.image_url?.url;
  const invalid = () => { throw new Error('Invalid vision canary: expected the 96x96 four-color RGB fixture'); };
  if (typeof url !== 'string' || url.length > 8192 || !url.startsWith('data:image/png;base64,')) invalid();
  const png = Buffer.from(url.split(',')[1], 'base64');
  if (png.length < 45 || png.toString('ascii', 1, 4) !== 'PNG' || png.toString('ascii', 12, 16) !== 'IHDR' ||
      png.readUInt32BE(16) !== 96 || png.readUInt32BE(20) !== 96 || png[24] !== 8 || png[25] !== 2 ||
      png.toString('ascii', 37, 41) !== 'IDAT') invalid();
  const stride = 96 * 3 + 1;
  const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)), { maxOutputLength: stride * 96 });
  if (pixels.length !== stride * 96) invalid();
  const palette = new Map([['220,38,38','red'], ['37,99,235','blue'], ['22,163,74','green'],
    ['250,204,21','yellow'], ['20,20,20','black']]);
  const names = ['top_left','top_right','bottom_left','bottom_right'];
  const colors = names.map((_, i) => {
    const row = (i < 2 ? 24 : 72) * stride;
    if (pixels[row] !== 0) invalid();
    const start = row + 1 + (i % 2 ? 72 : 24) * 3;
    return palette.get(pixels.subarray(start, start + 3).join(','));
  });
  if (colors.some(c => !c) || new Set(colors).size !== 4) invalid();
  return names.map((key, i) => key + '=' + colors[i]).join(' ');
}

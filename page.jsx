import fs from 'node:fs';
import path from 'node:path';
import GameLoader from './GameLoader';

export default function Page() {
  const html = fs.readFileSync(path.join(process.cwd(), 'game', 'body.html'), 'utf8');
  return (
    <>
      <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: html }} />
      <GameLoader />
    </>
  );
}

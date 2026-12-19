import Head from 'next/head';
import Converter from '../components/Converter';

export default function Home() {
  return (
    <>
      <Head>
        <title>SVG Studio · SVG, GIF &amp; Video to GIF</title>
        <meta
          name="description"
          content="Convert SVGs and videos to GIF or edit existing GIFs. Trim, resize, remove a background color, and adjust GIF quality."
        />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>
      <Converter />
    </>
  );
}

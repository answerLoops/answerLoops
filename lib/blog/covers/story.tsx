import { PopFrame, PopCard, PopSticker, pop } from './kit'

const muted = { display: 'flex', fontSize: 22, fontWeight: 700, color: pop.muted } as const

function Line({ w, mt = 12 }: { w: number; mt?: number }) {
  return <div style={{ display: 'flex', marginTop: mt, height: 11, width: w, borderRadius: 6, background: pop.line }} />
}

/* 3 AM: a question asked at 3:00 is answered, checked, in the same thread at 3:01 */
export function ThreeAmCover({ logoSrc }: { logoSrc: string }) {
  const night = '#6d5dfc'
  const blurple = '#5865f2'
  return (
    <PopFrame
      logoSrc={logoSrc}
      accent={night}
      glow={pop.teal}
      ring={pop.yellow}
      tag="IT'S 3 AM SOMEWHERE"
      headline={[{ text: 'Answered' }, { text: 'at 3:01 AM', highlight: true }, { text: 'while you sleep' }]}
      headlineSize={72}
    >
      {/* the question */}
      <PopCard left={670} top={70} width={450} rotate={-2} padding="18px 24px">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', fontSize: 22, fontWeight: 700, color: pop.white, background: blurple, padding: '4px 14px', borderRadius: 10 }}>#help</div>
          <div style={muted}>3:00 AM</div>
        </div>
        <div style={{ display: 'flex', marginTop: 14, fontSize: 30, fontWeight: 700, letterSpacing: -1, lineHeight: 1.15 }}>deploys fail with 401 since the v2 upgrade</div>
      </PopCard>

      {/* thread line */}
      <div style={{ position: 'absolute', left: 742, top: 238, width: 4, height: 110, background: 'rgba(255,255,255,0.55)', borderRadius: 2, display: 'flex' }} />

      {/* the answer, checked */}
      <PopCard left={700} top={300} width={440} rotate={1.5} border={`5px solid ${pop.teal}`} padding="18px 24px">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <div style={{ display: 'flex', width: 44, height: 44, borderRadius: 22, background: pop.teal, color: pop.navy, fontSize: 24, fontWeight: 700, alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>a</div>
            <div style={{ display: 'flex', fontSize: 24, fontWeight: 700 }}>answerLoops</div>
          </div>
          <div style={muted}>3:01 AM</div>
        </div>
        <Line w={370} mt={16} />
        <Line w={290} mt={10} />
        <div style={{ display: 'flex', marginTop: 16 }}>
          <div style={{ display: 'flex', fontSize: 20, fontWeight: 700, color: pop.navy, background: pop.line, borderRadius: 999, padding: '5px 14px', marginRight: 10 }}>2 sources</div>
          <div style={{ display: 'flex', fontSize: 20, fontWeight: 700, color: pop.navy, background: pop.yellow, borderRadius: 999, padding: '5px 14px' }}>92% checked</div>
        </div>
      </PopCard>

      <PopSticker color={pop.teal} textColor={pop.navy} rotate={-8} style={{ position: 'absolute', left: 1010, top: 24 }}>
        ZZZ
      </PopSticker>
    </PopFrame>
  )
}

import { Composition } from "remotion";
import { Promo } from "./Promo";
import { DURATION, FPS } from "./story";

export function Root() {
  return (
    <>
      {/* The video proper, for the README. */}
      <Composition id="Promo" component={Promo} durationInFrames={DURATION} fps={FPS} width={1920} height={1080} />
      {/* Same story at half size, for the GIF fallback. Promo draws at 1920x1080, so it is scaled down here. */}
      <Composition id="PromoGif" component={PromoSmall} durationInFrames={DURATION} fps={FPS} width={960} height={540} />
    </>
  );
}

function PromoSmall() {
  return (
    <div style={{ position: "relative", width: 1920, height: 1080, transform: "scale(0.5)", transformOrigin: "0 0" }}>
      <Promo />
    </div>
  );
}

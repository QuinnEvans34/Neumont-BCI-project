const openBCI = "https://docs.openbci.com/AddOns/Headwear/MarkIV/";
const lobes = [
  ["Frontal", "Planning, reasoning and voluntary movement. The forehead is on the right in this illustration.", "#bc4463"],
  ["Parietal", "Combines touch and body position with information about the space around you.", "#a060c6"],
  ["Temporal", "Helps you recognize sounds, understand speech and form memories.", "#269267"],
  ["Occipital", "Processes visual information. This is why visual experiments often examine the back of the head.", "#566ad4"],
];

export default function Reference() {
  return <article className="learn">
    <div className="intro">
      <p className="eyebrow">REFERENCE / BRAIN GAMES</p>
      <h1>From scalp to screen</h1>
      <p>How does a brain signal move a balance beam? Our brain–computer interface uses small voltage changes at the scalp to control games and explore responses to visual cues.</p>
    </div>
    <section className="learn-card">
      <figure>
        <img src="/reference/lobes.jpg" alt="Right hemisphere with the frontal, parietal, temporal and occipital lobes labeled" />
        <figcaption><a href="https://commons.wikimedia.org/wiki/File:BrainLobesLabelled.jpg">Scott Camazine, after Morel and Duval</a> · <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a></figcaption>
      </figure>
      <div>
        <p className="eyebrow">01 / ANATOMY</p>
        <h2>Four lobes working together</h2>
        <p>Most tasks involve several brain regions. Even a simple move in a game involves seeing, planning and responding.</p>
        <dl>{lobes.map(([name, text, color]) => <div key={name} style={{ borderColor: color }}><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
        <a href="https://www.ninds.nih.gov/health-information/public-education/brain-basics/brain-basics-know-your-brain">Explore the brain with NIH / NINDS ↗</a>
      </div>
    </section>
    <section className="learn-card">
      <figure>
        <a href="/reference/headset.jpg"><img className="headset-photo" src="/reference/headset.jpg" alt="OpenBCI eight-channel Ultracortex Mark IV with ear clips and wired Cyton board" /></a>
        <figcaption><a href={openBCI}>Headset photo and placement chart by OpenBCI ↗</a></figcaption>
      </figure>
      <div>
        <p className="eyebrow">02 / EQUIPMENT</p>
        <h2>Eight channels of EEG</h2>
        <p>Electroencephalography (EEG) measures voltage differences between scalp electrodes and a reference. The Cyton board samples each channel 250 times per second. Each trace mixes activity from multiple sources, including blinks and muscle movements.</p>
        <a href="/reference/sites.jpg"><img src="/reference/sites.jpg" alt="OpenBCI comparison of standard EEG positions and Mark IV electrode sockets" /></a>
        <p>The app defaults to <b>Fp1 / Fp2</b> at the forehead, <b>C3 / C4</b> centrally, <b>P7 / P8</b> toward the sides and <b>O1 / O2</b> at the back. Check the actual wiring before interpreting a recording.</p>
      </div>
    </section>
    <section className="learn-flow">
      <p className="eyebrow">03 / INSIDE THE EXPERIMENT</p>
      <h2>What the charts mean</h2>
      <div>
        <section><h3>Calibrate a baseline</h3><p>We filter the signal and check two-second windows for noise. Relative alpha is the fraction of 4–30 Hz power in the 8 to under 12 Hz band. We combine accepted channels using the median and collect 30 usable windows for a personal baseline.</p></section>
        <section><h3>Drive a game</h3><p>We compare new windows with that baseline and smooth the result into a score from 0 to 1. Watch the beam respond, grow a garden or stack stones in Cairn. A score of 0.5 represents baseline. The score cannot tell us what someone is thinking.</p></section>
        <section><h3>Explore visual responses</h3><p>Bilateral trials alternate left and right cues. Steady-state visual evoked potential (SSVEP) trials look for rhythms related to flickering targets. In Cards, the decoder compares three frequencies and can abstain when the evidence is weak.</p></section>
      </div>
      <p>In <a href="#visualizer">Visualizer</a>, inspect events alongside raw EEG. Compare runs with similar setups and keep simulated data separate from participant recordings.</p>
    </section>
  </article>;
}

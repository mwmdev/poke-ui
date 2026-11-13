// The demo video shows its poster and a "Watch the demo" button; the native controls appear once it plays.
for (const player of document.querySelectorAll('.player')) {
  const video = player.querySelector('video');
  player.querySelector('.play').addEventListener('click', () => {
    player.classList.add('playing');
    video.controls = true;
    video.play();
  });
}

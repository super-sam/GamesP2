/**
 * Bundled 100% offline dictionary of 168 fun, visual, drawable party words.
 */
export const SKRIBBL_WORD_BANK: readonly string[] = [
  // Animals
  'penguin', 'giraffe', 'octopus', 'elephant', 'flamingo', 'hedgehog', 'kangaroo',
  'dolphin', 'butterfly', 'chameleon', 'peacock', 'panda', 'turtle', 'shark',
  'crocodile', 'squirrel', 'owl', 'jellyfish', 'seahorse', 'lobster', 'bat',
  'camel', 'koala', 'zebra', 'bee', 'spider', 'snail', 'whale', 'parrot', 'frog',
  // Food & Drinks
  'pizza', 'avocado', 'cupcake', 'pancake', 'hamburger', 'popcorn', 'sushi',
  'watermelon', 'pineapple', 'pretzel', 'donut', 'croissant', 'spaghetti',
  'ice cream', 'taco', 'hot dog', 'strawberry', 'banana', 'coffee', 'milkshake',
  'lemonade', 'cheese', 'cookie', 'burrito', 'waffle', 'lollipop', 'cherry', 'carrot',
  // Everyday Objects
  'umbrella', 'backpack', 'headphones', 'guitar', 'telescope', 'compass', 'hourglass',
  'flashlight', 'toothbrush', 'bicycle', 'skateboard', 'scooter', 'camera', 'laptop',
  'microphone', 'scissors', 'hammer', 'ladder', 'key', 'candle', 'clock', 'glasses',
  'trophy', 'crown', 'diamond', 'balloon', 'kite', 'magnet', 'envelope', 'book',
  'piano', 'drum', 'violin', 'trumpet', 'watch', 'teapot', 'broom', 'bucket',
  // Nature & Weather
  'volcano', 'rainbow', 'tornado', 'cactus', 'waterfall', 'lightning', 'snowflake',
  'mushroom', 'palm tree', 'campfire', 'mountain', 'island', 'sunrise', 'comet',
  'tornado', 'cloud', 'river', 'ocean', 'forest', 'sunflower', 'rose', 'acorn',
  'icicle', 'glacier', 'geyser', 'canyon', 'beach', 'moon',
  // Adventure, Sci-Fi & Fantasy
  'astronaut', 'rocket', 'submarine', 'pirate', 'dragon', 'unicorn', 'robot',
  'mermaid', 'wizard', 'vampire', 'ghost', 'alien', 'ufo', 'castle', 'treasure',
  'ninja', 'knight', 'viking', 'superhero', 'mermaid', 'spaceship', 'portal',
  'jetpack', 'time machine', 'phoenix', 'kraken', 'cyborg', 'elf',
  // Places, Vehicles & Fun
  'lighthouse', 'windmill', 'igloo', 'pyramid', 'bridge', 'ferris wheel',
  'roller coaster', 'hot air balloon', 'helicopter', 'sailboat', 'train', 'tractor',
  'ambulance', 'fire truck', 'snowman', 'scarecrow', 'boomerang', 'yo-yo',
  'bowling', 'chess', 'soccer', 'basketball', 'surfing', 'skiing', 'fishing',
  'camping', 'juggling', 'magic', 'fireworks', 'birthday', 'karaoke',
].filter((word, idx, arr) => arr.indexOf(word) === idx);

/**
 * Picks `count` unique words from the offline dictionary, avoiding recently used words.
 */
export function pickWordChoices(count: number, usedWords: readonly string[]): string[] {
  const used = new Set(usedWords.map((w) => w.toLowerCase()));
  let pool = SKRIBBL_WORD_BANK.filter((w) => !used.has(w.toLowerCase()));
  if (pool.length < count) {
    pool = [...SKRIBBL_WORD_BANK];
  }

  const copy = [...pool];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }

  return copy.slice(0, count);
}

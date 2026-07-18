// Test stub for `react-native`. geo.ts only touches `Platform`; the engine
// never calls the code paths that use it. Just enough to load the module.
export const Platform = {
  OS: 'ios',
  select: (obj) => obj.ios ?? obj.default ?? obj.native,
};
export default { Platform };

const route = new URLSearchParams(location.search);
if (route.get('approval') === '1') {
  void import('./approval-window');
} else {
  void import('./main');
}

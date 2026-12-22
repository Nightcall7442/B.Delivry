// The background task is defined before anything else: Android may start this bundle with no screen
// at all, only to hand it a position, and the router would then never load the shift's code.
import './src/features/background';
import 'expo-router/entry';

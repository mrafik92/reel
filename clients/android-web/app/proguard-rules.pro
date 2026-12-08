# App-specific R8 rules. The page reaches native code only through CastBridge's web message channel
# (#485), which needs no reflection. The Cast SDK finds its options provider by the class name in the
# manifest, so keep it.
-keep class app.reel.android.web.ReelCastOptions { <init>(); }

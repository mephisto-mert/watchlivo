# Keep JavascriptInterface annotations, signatures, and all bridge methods intact under R8
-keepattributes JavascriptInterface,Annotation,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Watchlivo application classes, native bridge objects, and foreground service
-keep class online.watchlivo.app.** { *; }

# AndroidX Media3 & WebKit
-keep class androidx.media3.** { *; }
-keep class androidx.webkit.** { *; }

# OkHttp / Okio
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.codehaus.mojo.animal_sniffer.**
-keepclassmembers class okhttp3.** { *; }

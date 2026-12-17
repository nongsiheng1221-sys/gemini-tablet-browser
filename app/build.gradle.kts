plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.gemini.tabletbrowser"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.gemini.tabletbrowser"
        minSdk = 24
        targetSdk = 35
        versionCode = 6
        versionName = "6.0"

        ndk {
            // 仅打包现代安卓平板主流 64 位架构，APK 体积直接减半
            abiFilters += listOf("arm64-v8a")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.mozilla.geckoview:geckoview:134.0.20250120135430")
}

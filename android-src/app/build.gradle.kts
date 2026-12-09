plugins {
  id("com.android.application")
}

android {
  namespace = "mw.malawidartshub.live"
  compileSdk = 37

  defaultConfig {
    applicationId = "mw.malawidartshub.live"
    minSdk = 24
    targetSdk = 37
    versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
    versionName = "1.0." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
  }
  signingConfigs {
    // Stable signing key comes from GitHub secrets (MDH_KEYSTORE_B64 + MDH_KEYSTORE_PASSWORD) when set;
    // otherwise the build falls back to a debug key.
    val ks = System.getenv("MDH_KEYSTORE_FILE")
    if (ks != null && file(ks).exists()) {
      create("mdh") {
        storeFile = file(ks)
        storePassword = System.getenv("MDH_KEYSTORE_PASSWORD")
        keyAlias = "mdh"
        keyPassword = System.getenv("MDH_KEYSTORE_PASSWORD")
      }
    }
  }
  buildTypes {
    release {
      isMinifyEnabled = false
      signingConfig = signingConfigs.findByName("mdh") ?: signingConfigs.getByName("debug")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
}

kotlin {
  jvmToolchain(17)
}

dependencies {
  implementation("com.github.pedroSG94.RootEncoder:library:2.8.2")
}

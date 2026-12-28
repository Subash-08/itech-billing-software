import type {NextConfig} from 'next';

const config: NextConfig = {
  devIndicators: false,
  webpack(config, {webpack}) {
    // ExcelJS only uses local workbook bytes. unzipper's optional S3 v3
    // adapter is never called by this app and its SDK is not installed.
    config.plugins.push(new webpack.IgnorePlugin({
      resourceRegExp: /^@aws-sdk\/client-s3$/,
      contextRegExp: /[\\/]unzipper[\\/]lib[\\/]Open$/,
    }));
    return config;
  },
};

export default config;

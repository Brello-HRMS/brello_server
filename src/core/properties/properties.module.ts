import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import propertiesYaml from './properties.yaml';

@Module({
  imports: [
    ConfigModule.forRoot({
      envFilePath: ['.env.local', '.env.prod', '.env'],
      load: [propertiesYaml],
      isGlobal: true,
    }),
  ],
})
export class PropertiesModule {}
